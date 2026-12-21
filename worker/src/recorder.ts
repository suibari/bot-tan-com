/**
 * cron 1回ぶんの処理（取得 → 1分の記録 → 集計の更新 → 障害判定）。
 * D1 への読み書きは index.ts 側。ここは入出力を受け取って結果を返すだけ。
 */
import {
  addMinute,
  advanceRuns,
  classifySample,
  observe,
  type BucketCounts,
  type IncidentAction,
  type RunState,
  type Sample,
} from './aggregate';
import { extractDiskPercent, extractPartStates } from './tiles';

export const FETCH_TIMEOUT_MS = 10_000;
export const RETRY_DELAY_MS = 5_000;

export interface FetchDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  wait: (ms: number) => Promise<void>;
}

async function tryFetch(url: string, deps: FetchDeps): Promise<unknown> {
  const response = await deps.fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'bot-tan-status-worker' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object') throw new Error('not an object');
  return body;
}

/**
 * /health を取得して1分ぶんの記録にする。失敗したら5秒後に1回だけ再試行し、
 * それでも失敗したら取得不可（fetched=false）。
 * 返す Sample には部品 ID と状態、ディスク使用率しか入らない。
 */
export async function fetchSample(url: string, minute: number, deps: FetchDeps): Promise<Sample> {
  let body: unknown;
  try {
    body = await tryFetch(url, deps);
  } catch {
    await deps.wait(RETRY_DELAY_MS);
    try {
      body = await tryFetch(url, deps);
    } catch {
      return { minute, fetched: false, parts: {}, diskPercent: null };
    }
  }
  return { minute, fetched: true, parts: extractPartStates(body), diskPercent: extractDiskPercent(body) };
}

export interface MinutePlan {
  daily: BucketCounts;
  hourly: BucketCounts;
  runs: RunState;
  runsChanged: boolean;
  actions: IncidentAction[];
}

/** 前回までの集計と区間に、この1分を足した結果。 */
export function planMinute(input: {
  sample: Sample;
  daily: BucketCounts;
  hourly: BucketCounts;
  runs: RunState;
}): MinutePlan {
  const classes = classifySample(input.sample);
  const { state, actions } = advanceRuns(input.runs, input.sample.minute, observe(input.sample));
  return {
    daily: addMinute(input.daily, classes),
    hourly: addMinute(input.hourly, classes),
    runs: state,
    runsChanged: JSON.stringify(state) !== JSON.stringify(input.runs),
    actions,
  };
}

/** samples に入れる値。lastError / message などはここに来る前に落ちている。 */
export function sampleRow(sample: Sample): [number, number, string | null, number | null] {
  return [sample.minute, sample.fetched ? 1 : 0, sample.fetched ? JSON.stringify(sample.parts) : null, sample.diskPercent];
}
