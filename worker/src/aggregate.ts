/**
 * 記録・集計・障害判定の純粋関数。D1 や fetch には触らない（テストしやすくするため）。
 */
import {
  PARTS,
  RETIRED_TILES,
  STATUS_TILES,
  TILE_RULES,
  isProbeTile,
  partConfig,
  partRule,
  tileStates,
  type PartConfig,
  type PartState,
  type RetiredTileId,
  type StatusTileId,
  type TileRule,
} from './tiles';

// ------------------------------------------------------------------ time --

export const MINUTE_MS = 60_000;
const JST_OFFSET_MS = 9 * 60 * MINUTE_MS;

/** Unix 分（epoch ms / 60000 の切り捨て）。samples の主キー。 */
export function unixMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS);
}

/** JST の日付（YYYYMMDD の整数）。daily の主キー。日付境界は JST 0:00。 */
export function jstDayKey(minute: number): number {
  const d = new Date(minute * MINUTE_MS + JST_OFFSET_MS);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** 20261221 → "2026-12-21" */
export function dayKeyToIso(key: number): string {
  const s = String(key);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Unix 時（分 / 60）。JST は UTC+9 の整数時間ずれなので、時の境界は JST と一致する。 */
export function unixHour(minute: number): number {
  return Math.floor(minute / 60);
}

/** minute を含む JST の日から遡って n 日分の日付キー（古い順）。 */
export function lastJstDays(minute: number, n: number): number[] {
  const days: number[] = [];
  for (let i = n - 1; i >= 0; i -= 1) days.push(jstDayKey(minute - i * 1440));
  return days;
}

// --------------------------------------------------------------- minutes --

/**
 * 1分ぶんの区分。
 * - unreachable: Worker が /health を取得できなかった（取得不可）。
 * - unknown: 取得はできたが、その部品・タイルの状態が分からない（unknown / unconfigured / 部品なし）。
 */
export type MinuteClass = 'ok' | 'stale' | 'down' | 'unreachable' | 'unknown';

/** 分数の内訳。順番は [ok, stale, down, unreachable, unknown]。 */
export type Counts = [number, number, number, number, number];
const CLASS_INDEX: Record<MinuteClass, number> = { ok: 0, stale: 1, down: 2, unreachable: 3, unknown: 4 };

export function emptyCounts(): Counts {
  return [0, 0, 0, 0, 0];
}

export function classOf(state: PartState | undefined): MinuteClass {
  return state === 'ok' || state === 'stale' || state === 'down' ? state : 'unknown';
}

/** 1回の記録。fetched=false なら取得不可。parts は ID → 状態だけ。 */
export interface Sample {
  minute: number;
  fetched: boolean;
  parts: Record<string, PartState>;
  diskPercent: number | null;
}

/** いまの /health に部品があるタイル。 */
const MONITORED_TILES = new Set<StatusTileId>(
  (PARTS as readonly { tile: StatusTileId; status: string }[])
    .filter((part) => part.status === 'live')
    .map((part) => part.tile),
);

export interface MinuteClasses {
  tiles: Record<StatusTileId, MinuteClass>;
  parts: Record<string, MinuteClass>;
}

/**
 * 1分の記録をタイル・部品ごとの区分にする。
 * 取得不可のときは、全タイルと対応表にある全部品を unreachable にする（down とは塗らない）。
 * 対応表に無い ID の部品も記録するが、タイルには入れない。
 */
export function classifySample(sample: Pick<Sample, 'fetched' | 'parts'>): MinuteClasses {
  const tiles = {} as Record<StatusTileId, MinuteClass>;
  const parts: Record<string, MinuteClass> = {};
  if (!sample.fetched) {
    // live の部品が1つも無いタイルは「監視していない」ので、取得不可にもしない。
    // 外形監視（probe）の部品とタイルは /health に頼らないので、取れた状態をそのまま数える。
    const states = tileStates(sample.parts);
    for (const tile of STATUS_TILES) {
      tiles[tile] = isProbeTile(tile) ? classOf(states[tile]) : MONITORED_TILES.has(tile) ? 'unreachable' : 'unknown';
    }
    for (const part of PARTS as readonly PartConfig[]) {
      if (part.source === 'probe') parts[part.id] = classOf(sample.parts[part.id]);
      else if (part.status === 'live') parts[part.id] = 'unreachable';
    }
    return { tiles, parts };
  }
  const states = tileStates(sample.parts);
  for (const tile of STATUS_TILES) tiles[tile] = classOf(states[tile]);
  for (const [id, state] of Object.entries(sample.parts)) parts[id] = classOf(state);
  return { tiles, parts };
}

// ------------------------------------------------------------- buckets --

/** daily / hourly の1行に入る、タイル・部品ごとの分数。 */
export interface BucketCounts {
  t: Partial<Record<StatusTileId, Counts>>;
  p: Record<string, Counts>;
}

export function emptyBucket(): BucketCounts {
  return { t: {}, p: {} };
}

export function parseBucket(text: string | null | undefined): BucketCounts {
  if (!text) return emptyBucket();
  try {
    const value = JSON.parse(text) as Partial<BucketCounts>;
    return { t: value.t ?? {}, p: value.p ?? {} };
  } catch {
    return emptyBucket();
  }
}

/** バケツに1分ぶんを足す（元のオブジェクトは変えない）。 */
export function addMinute(bucket: BucketCounts, classes: MinuteClasses): BucketCounts {
  const next: BucketCounts = { t: { ...bucket.t }, p: { ...bucket.p } };
  for (const [tile, cls] of Object.entries(classes.tiles) as [StatusTileId, MinuteClass][]) {
    const counts = [...(next.t[tile] ?? emptyCounts())] as Counts;
    counts[CLASS_INDEX[cls]] += 1;
    next.t[tile] = counts;
  }
  for (const [part, cls] of Object.entries(classes.parts)) {
    const counts = [...(next.p[part] ?? emptyCounts())] as Counts;
    counts[CLASS_INDEX[cls]] += 1;
    next.p[part] = counts;
  }
  return next;
}

export function sumCounts(list: readonly (Counts | undefined)[]): Counts {
  const total = emptyCounts();
  for (const counts of list) {
    if (!counts) continue;
    for (let i = 0; i < 5; i += 1) total[i] += counts[i] ?? 0;
  }
  return total;
}

// ---------------------------------------------------------- bar levels --

/**
 * バー1本の色。
 * - none: 記録なし（灰）。記録が無い、または状態が分かる分が1つも無い。
 * - unreachable: 取得不可（斜線）。
 */
export type BarLevel = 'ok' | 'stale' | 'down' | 'unreachable' | 'none';

/** 色のしきい値（分）。issue #9 の案。スクリーンショット確認時に調整してよい。 */
export const LEVEL_THRESHOLDS = { downRed: 10, staleYellow: 10, unreachableHatch: 10 } as const;

/**
 * 日別（と時間別）バーの色を決める。
 * - 赤: down 10分以上
 * - 斜線: 取得不可 10分以上（赤でないとき）
 * - 黄: stale 10分以上、または down 1〜9分
 * - 緑: down 0分かつ stale 10分未満
 * - 灰: 記録なし（ok / stale / down / 取得不可 がどれも 0）
 * 取得不可が10分未満のときは色を変えない（内訳には出る）。
 */
export function barLevel(counts: Counts, thresholds = LEVEL_THRESHOLDS): BarLevel {
  const [ok, stale, down, unreachable] = counts;
  if (down >= thresholds.downRed) return 'down';
  if (unreachable >= thresholds.unreachableHatch) return 'unreachable';
  if (stale >= thresholds.staleYellow || down > 0) return 'stale';
  if (ok + stale + down === 0) return unreachable > 0 ? 'unreachable' : 'none';
  return 'ok';
}

// --------------------------------------------------------------- uptime --

export interface Uptime {
  /** 正常に数えた分。 */
  up: number;
  /** 分母。unknown / unconfigured / 取得不可（unreachableAsDown でなければ）を除く。 */
  total: number;
  /** 0〜1。分母が 0 なら null（「—%」と出す。100% と見せない）。 */
  ratio: number | null;
}

/**
 * 正常だった割合。
 * - 分母 = ok + stale + down (+ 取得不可: 旧 botServer の部品を含むタイルだけ。停止として数える)
 * - 分子 = ok (+ stale: stale が停止を意味しない部品・タイルだけ)
 * - ok / stale / down が1分も無い期間は null（取得不可しか無い・部品が無いタイル）
 */
export function uptime(counts: Counts, rule: TileRule): Uptime {
  const [ok, stale, down, unreachable] = counts;
  const up = ok + (rule.staleIsUp ? stale : 0);
  const total = ok + stale + down + (rule.unreachableAsDown ? unreachable : 0);
  // 状態が分かった分が1つも無い期間は、取得不可だけで 0% にもしない（「—%」）。
  if (ok + stale + down === 0) return { up, total, ratio: null };
  return { up, total, ratio: total === 0 ? null : up / total };
}

export function tileUptime(tile: StatusTileId, counts: Counts): Uptime {
  return uptime(counts, TILE_RULES[tile]);
}

export function partUptime(partId: string, counts: Counts): Uptime {
  const config = partConfig(partId);
  return uptime(counts, config ? partRule(config) : { unreachableAsDown: false, staleIsUp: false });
}

// ------------------------------------------------------------ incidents --

/** 障害一覧の対象。タイル、または取得不可（fetch）。記録しなくなったタイルも古い行に残る。 */
export type IncidentSubject = StatusTileId | RetiredTileId | 'fetch';
export type IncidentKind = 'down' | 'stale' | 'unreachable';

/** 障害として数える継続時間（分）。 */
export const INCIDENT_MIN_MINUTES = 2;

/** 続いている「悪い状態」の区間。incident が true なら incidents テーブルに行がある。 */
export interface Run {
  since: number;
  last: number;
  kind: IncidentKind;
  parts: string[];
  incident: boolean;
}

export type RunState = Partial<Record<IncidentSubject, Run>>;

export type IncidentAction =
  | { type: 'open'; subject: IncidentSubject; started: number; kind: IncidentKind; parts: string[] }
  | { type: 'update'; subject: IncidentSubject; started: number; kind: IncidentKind; parts: string[] }
  | { type: 'close'; subject: IncidentSubject; started: number; ended: number };

/** 1分ぶんの観測。undefined はその分は観測できなかった（区間を延ばしも終わらせもしない）。 */
export interface Observation {
  bad: IncidentKind | null;
  parts: string[];
}

const KIND_RANK: Record<IncidentKind, number> = { stale: 0, unreachable: 1, down: 2 };

function worseKind(a: IncidentKind, b: IncidentKind): IncidentKind {
  return KIND_RANK[b] > KIND_RANK[a] ? b : a;
}

/**
 * 1分の記録から、障害判定のための観測を作る。
 * - 取得不可は fetch だけを悪くし、タイルは観測なし（全タイルの障害にはしない）。
 *   ただし外形監視（probe）のタイルは /health と無関係に観測する。
 * - 取得できたときは fetch を正常に戻し、各タイルは down / stale を悪い状態とする。
 */
export function observe(sample: Pick<Sample, 'fetched' | 'parts'>): Partial<Record<IncidentSubject, Observation>> {
  const obs: Partial<Record<IncidentSubject, Observation>> = {
    fetch: sample.fetched ? { bad: null, parts: [] } : { bad: 'unreachable', parts: [] },
  };
  const tiles = tileStates(sample.parts);
  for (const tile of STATUS_TILES) {
    // /health が取れない分も、外形監視のタイルは観測できている。状態が分からない分は観測なし。
    if (!sample.fetched && !isProbeTile(tile)) continue;
    if (isProbeTile(tile) && tiles[tile] === 'unknown') continue;
    const state = tiles[tile];
    const bad = state === 'down' || state === 'stale' ? state : null;
    const parts = bad
      ? PARTS.filter((part) => part.tile === tile)
          .map((part) => part.id as string)
          .filter((id) => sample.parts[id] === 'down' || sample.parts[id] === 'stale')
      : [];
    obs[tile] = { bad, parts };
  }
  return obs;
}

/**
 * 区間を1分ぶん進める。悪い状態が INCIDENT_MIN_MINUTES 分以上続いたら障害を開き、
 * 正常に戻った分を復旧時刻として閉じる。1分だけの悪化は障害にしない。
 */
export function advanceRuns(
  prev: RunState,
  minute: number,
  observations: Partial<Record<IncidentSubject, Observation>>,
): { state: RunState; actions: IncidentAction[] } {
  const state: RunState = { ...prev };
  const actions: IncidentAction[] = [];

  // 記録しなくなったタイル（RETIRED_TILES）の区間はもう観測されないので、ここで閉じる。
  // 開いたままの障害が「継続中」と出続けないように。
  for (const subject of RETIRED_TILES) {
    const run = state[subject];
    if (!run) continue;
    if (run.incident) actions.push({ type: 'close', subject, started: run.since, ended: minute });
    delete state[subject];
  }

  for (const [subject, obs] of Object.entries(observations) as [IncidentSubject, Observation][]) {
    const run = state[subject];
    if (obs.bad) {
      if (!run) {
        state[subject] = { since: minute, last: minute, kind: obs.bad, parts: [...obs.parts], incident: false };
        continue;
      }
      const kind = worseKind(run.kind, obs.bad);
      const parts = [...new Set([...run.parts, ...obs.parts])];
      const next: Run = { ...run, last: minute, kind, parts };
      if (!run.incident && next.last - next.since + 1 >= INCIDENT_MIN_MINUTES) {
        next.incident = true;
        actions.push({ type: 'open', subject, started: next.since, kind, parts });
      } else if (run.incident && (kind !== run.kind || parts.length !== run.parts.length)) {
        actions.push({ type: 'update', subject, started: next.since, kind, parts });
      }
      state[subject] = next;
    } else if (run) {
      if (run.incident) actions.push({ type: 'close', subject, started: run.since, ended: minute });
      delete state[subject];
    }
  }

  return { state, actions };
}
