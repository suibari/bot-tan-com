/**
 * bot-tan.com ステータス履歴 Worker（issue #9）。
 *
 * - scheduled（毎分）: https://bot-tan.suibari.com/health を取得し、Nagi Frontend の URL
 *   （probes.ts）を外から確認して D1 に1分1行で記録し、日別・時間別の集計と障害（incidents）を更新する。
 * - fetch: GET /history で集計テーブルから履歴を返す。CORS は ALLOWED_ORIGINS のオリジンだけ。
 *   Cache API で60秒キャッシュする（workers.dev では効かないことがある。効かなくても1回約130行の読み取り）。
 */
import {
  jstDayKey,
  parseBucket,
  unixHour,
  unixMinute,
  type IncidentAction,
  type RunState,
  type Sample,
} from './aggregate';
import { buildHistory, HISTORY_DAYS, HISTORY_HOURS, type IncidentRow } from './history';
import { runProbes } from './probes';
import { fetchSample, planMinute, sampleRow, withProbes } from './recorder';
import { isPartState, type PartState } from './tiles';

export interface Env {
  DB: D1Database;
  HEALTH_URL: string;
  /** カンマ区切り。例: "https://bot-tan.com,https://www.bot-tan.com" */
  ALLOWED_ORIGINS: string;
}

const RAW_RETENTION_DAYS = 90;
const HOURLY_RETENTION_DAYS = 30;
const CACHE_SECONDS = 60;
const INCIDENT_LIMIT = 10;

// ------------------------------------------------------------- record --

export async function recordMinute(env: Env, nowMs: number): Promise<void> {
  const minute = unixMinute(nowMs);
  const deps = {
    fetch: (url: string, init?: RequestInit) => fetch(url, init),
    wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
  // /health と外形監視（Nagi Frontend）は互いに待たずに並べて走らせる。
  const [health, probes] = await Promise.all([fetchSample(env.HEALTH_URL, minute, deps), runProbes(deps)]);
  const sample = withProbes(health, probes);

  const day = jstDayKey(minute);
  const hour = unixHour(minute);
  const [dailyRow, hourlyRow, runsRow, existing] = await env.DB.batch<{ counts?: string; value?: string }>([
    env.DB.prepare('SELECT counts FROM daily WHERE day = ?1').bind(day),
    env.DB.prepare('SELECT counts FROM hourly WHERE hour = ?1').bind(hour),
    env.DB.prepare("SELECT value FROM meta WHERE key = 'runs'"),
    env.DB.prepare('SELECT minute FROM samples WHERE minute = ?1').bind(minute),
  ]);
  // 同じ分が2回来ても二重に数えない。
  if (existing?.results.length) return;

  let runs: RunState = {};
  try {
    runs = JSON.parse(runsRow?.results[0]?.value ?? '{}') as RunState;
  } catch {
    runs = {};
  }

  const plan = planMinute({
    sample,
    daily: parseBucket(dailyRow?.results[0]?.counts),
    hourly: parseBucket(hourlyRow?.results[0]?.counts),
    runs,
  });

  // batch は1トランザクション。生データと集計が片方だけ書かれることはなく、
  // 同じ分が同時に走っても samples の主キー衝突で後の方が丸ごと取り消される。
  const writes: D1PreparedStatement[] = [
    env.DB.prepare('INSERT INTO samples (minute, fetched, parts, disk_pct) VALUES (?1, ?2, ?3, ?4)').bind(
      ...sampleRow(sample),
    ),
    env.DB.prepare(
      'INSERT INTO daily (day, counts) VALUES (?1, ?2) ON CONFLICT(day) DO UPDATE SET counts = excluded.counts',
    ).bind(day, JSON.stringify(plan.daily)),
    env.DB.prepare(
      'INSERT INTO hourly (hour, counts) VALUES (?1, ?2) ON CONFLICT(hour) DO UPDATE SET counts = excluded.counts',
    ).bind(hour, JSON.stringify(plan.hourly)),
    ...plan.actions.map((action) => incidentStatement(env.DB, action)),
  ];
  if (plan.runsChanged) {
    writes.push(
      env.DB.prepare(
        "INSERT INTO meta (key, value) VALUES ('runs', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).bind(JSON.stringify(plan.runs)),
    );
  }
  // 1日1回（JST 04:07）古い生データと時間別集計を消す。
  if (minute % 1440 === (19 * 60 + 7) % 1440) {
    writes.push(
      env.DB.prepare('DELETE FROM samples WHERE minute < ?1').bind(minute - RAW_RETENTION_DAYS * 1440),
      env.DB.prepare('DELETE FROM hourly WHERE hour < ?1').bind(hour - HOURLY_RETENTION_DAYS * 24),
    );
  }
  await env.DB.batch(writes);
}

function incidentStatement(db: D1Database, action: IncidentAction): D1PreparedStatement {
  switch (action.type) {
    case 'open':
      return db
        .prepare('INSERT OR IGNORE INTO incidents (subject, started, ended, kind, parts) VALUES (?1, ?2, NULL, ?3, ?4)')
        .bind(action.subject, action.started, action.kind, action.parts.join(','));
    case 'update':
      return db
        .prepare('UPDATE incidents SET kind = ?3, parts = ?4 WHERE subject = ?1 AND started = ?2')
        .bind(action.subject, action.started, action.kind, action.parts.join(','));
    case 'close':
      return db
        .prepare('UPDATE incidents SET ended = ?3 WHERE subject = ?1 AND started = ?2')
        .bind(action.subject, action.started, action.ended);
  }
}

// ------------------------------------------------------------- history --

async function loadHistory(env: Env, nowMs: number) {
  const nowMinute = unixMinute(nowMs);
  const firstDay = jstDayKey(nowMinute - (HISTORY_DAYS - 1) * 1440);
  const firstHour = unixHour(nowMinute) - (HISTORY_HOURS - 1);
  const [daily, hourly, latest, incidents] = await env.DB.batch([
    env.DB.prepare('SELECT day, counts FROM daily WHERE day >= ?1').bind(firstDay),
    env.DB.prepare('SELECT hour, counts FROM hourly WHERE hour >= ?1').bind(firstHour),
    env.DB.prepare('SELECT minute, fetched, parts, disk_pct FROM samples ORDER BY minute DESC LIMIT 1'),
    env.DB.prepare('SELECT subject, started, ended, kind, parts FROM incidents ORDER BY started DESC LIMIT ?1').bind(
      INCIDENT_LIMIT,
    ),
  ]);

  const latestRow = latest?.results[0] as
    | { minute: number; fetched: number; parts: string | null; disk_pct: number | null }
    | undefined;

  return buildHistory({
    nowMinute,
    daily: new Map(
      ((daily?.results ?? []) as { day: number; counts: string }[]).map((row) => [row.day, parseBucket(row.counts)]),
    ),
    hourly: new Map(
      ((hourly?.results ?? []) as { hour: number; counts: string }[]).map((row) => [row.hour, parseBucket(row.counts)]),
    ),
    latest: latestRow ? toSample(latestRow) : null,
    incidents: (incidents?.results ?? []) as unknown as IncidentRow[],
  });
}

function toSample(row: { minute: number; fetched: number; parts: string | null; disk_pct: number | null }): Sample {
  const parts: Record<string, PartState> = {};
  if (row.parts) {
    try {
      for (const [id, state] of Object.entries(JSON.parse(row.parts) as Record<string, unknown>)) {
        if (isPartState(state)) parts[id] = state;
      }
    } catch {
      // 壊れた行は部品なしとして扱う。
    }
  }
  return { minute: row.minute, fetched: row.fetched === 1, parts, diskPercent: row.disk_pct };
}

// ---------------------------------------------------------------- http --

export function allowedOrigin(origin: string | null, allowed: string): string | null {
  if (!origin) return null;
  const list = allowed
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return list.includes(origin) ? origin : null;
}

function withCors(response: Response, origin: string | null): Response {
  const next = new Response(response.body, response);
  next.headers.set('Vary', 'Origin');
  if (origin) {
    next.headers.set('Access-Control-Allow-Origin', origin);
    next.headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  }
  return next;
}

async function handleFetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const origin = allowedOrigin(request.headers.get('Origin'), env.ALLOWED_ORIGINS ?? '');

  if (request.method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204, headers: { 'Access-Control-Max-Age': '86400' } }), origin);
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return withCors(new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, OPTIONS' } }), origin);
  }
  if (url.pathname !== '/history' && url.pathname !== '/') {
    return withCors(new Response('Not Found', { status: 404 }), origin);
  }

  // クエリは使わない。キャッシュキーを1つにして、余計なキーで D1 を読ませない。
  const cacheKey = new Request(new URL('/history', url.origin).toString(), { method: 'GET' });
  const cache = (caches as unknown as { default: Cache }).default;
  const cached = await cache.match(cacheKey);
  if (cached) return withCors(cached, origin);

  try {
    const body = await loadHistory(env, Date.now());
    const response = new Response(JSON.stringify(body), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${CACHE_SECONDS}`,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return withCors(response, origin);
  } catch (error) {
    console.error('history failed', error instanceof Error ? error.message : String(error));
    return withCors(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }), origin);
  }
}

export default {
  fetch: handleFetch,
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await recordMinute(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
