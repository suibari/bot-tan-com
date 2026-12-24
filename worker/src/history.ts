/**
 * 履歴 API の応答を、集計テーブルの行から組み立てる純粋関数。
 * 生データ（samples）は最新1行しか読まない。
 */
import {
  addMinute,
  barLevel,
  classifySample,
  dayKeyToIso,
  emptyBucket,
  lastJstDays,
  partUptime,
  sumCounts,
  tileUptime,
  unixHour,
  MINUTE_MS,
  type BarLevel,
  type BucketCounts,
  type Counts,
  type IncidentKind,
  type IncidentSubject,
  type Sample,
  type Uptime,
} from './aggregate';
import { PARTS, STATUS_TILES, TILE_RULES, isProbeTile, tileStates, type PartConfig, type PartState, type StatusTileId } from './tiles';

export const HISTORY_DAYS = 90;
export const SHORT_DAYS = 30;
export const HISTORY_HOURS = 24;

/** バー1本: [色, ok, stale, down, 取得不可, 不明]（分） */
export type Bar = [BarLevel, number, number, number, number, number];

export interface UptimeView {
  /** 0〜100。分母が 0 なら null。 */
  percent: number | null;
  upMinutes: number;
  totalMinutes: number;
}

export interface PartHistory {
  id: string;
  uptime90: UptimeView;
  uptime30: UptimeView;
  days: Bar[];
}

export interface TileHistory {
  id: StatusTileId;
  rule: { unreachableAsDown: boolean; staleIsUp: boolean };
  uptime90: UptimeView;
  uptime30: UptimeView;
  days: Bar[];
  hours: Bar[];
  parts: PartHistory[];
}

export interface IncidentView {
  subject: IncidentSubject;
  kind: IncidentKind;
  startedAt: string;
  endedAt: string | null;
  minutes: number;
  parts: string[];
}

export interface LatestView {
  at: string;
  fetched: boolean;
  tiles: Record<StatusTileId, PartState>;
  parts: Record<string, PartState>;
  diskPercent: number | null;
}

export interface HistoryResponse {
  generatedAt: string;
  /** バーの日付（JST、古い順）。 */
  days: string[];
  /** 24時間帯の各時の開始時刻（ISO、古い順）。 */
  hours: string[];
  latest: LatestView | null;
  tiles: TileHistory[];
  incidents: IncidentView[];
}

export interface IncidentRow {
  subject: string;
  started: number;
  ended: number | null;
  kind: string;
  parts: string | null;
}

function toBar(counts: Counts | undefined): Bar {
  const c = counts ?? ([0, 0, 0, 0, 0] as Counts);
  return [barLevel(c), c[0], c[1], c[2], c[3], c[4]];
}

function view(u: Uptime): UptimeView {
  return {
    // 99.999% を 100% と丸めて見せないよう、切り捨てで小数2桁。
    percent: u.ratio === null ? null : Math.floor(u.ratio * 10000) / 100,
    upMinutes: u.up,
    totalMinutes: u.total,
  };
}

export function buildHistory(input: {
  nowMinute: number;
  daily: Map<number, BucketCounts>;
  hourly: Map<number, BucketCounts>;
  latest: Sample | null;
  incidents: IncidentRow[];
}): HistoryResponse {
  const { nowMinute, daily, hourly, latest } = input;
  const dayKeys = lastJstDays(nowMinute, HISTORY_DAYS);
  const shortKeys = dayKeys.slice(-SHORT_DAYS);
  const nowHour = unixHour(nowMinute);
  const hourKeys = Array.from({ length: HISTORY_HOURS }, (_, i) => nowHour - (HISTORY_HOURS - 1) + i);

  const dayBucket = (key: number) => daily.get(key) ?? emptyBucket();
  const hourBucket = (key: number) => hourly.get(key) ?? emptyBucket();

  const tiles: TileHistory[] = STATUS_TILES.map((id) => {
    const dayCounts = dayKeys.map((key) => dayBucket(key).t[id]);
    const shortCounts = shortKeys.map((key) => dayBucket(key).t[id]);
    const parts = (PARTS as readonly PartConfig[])
      .filter((part) => part.tile === id)
      // まだ /health に無い部品（提案中・旧構成）は、状態が分かった分が1分でもあるときだけ出す。
      .filter((part) => {
        if (part.status === 'live') return true;
        const [ok, stale, down] = sumCounts(dayKeys.map((key) => dayBucket(key).p[part.id]));
        return ok + stale + down > 0;
      })
      .map((part) => {
        const counts = dayKeys.map((key) => dayBucket(key).p[part.id]);
        const short = shortKeys.map((key) => dayBucket(key).p[part.id]);
        return {
          id: part.id,
          uptime90: view(partUptime(part.id, sumCounts(counts))),
          uptime30: view(partUptime(part.id, sumCounts(short))),
          days: counts.map(toBar),
        };
      });
    return {
      id,
      rule: TILE_RULES[id],
      uptime90: view(tileUptime(id, sumCounts(dayCounts))),
      uptime30: view(tileUptime(id, sumCounts(shortCounts))),
      days: dayCounts.map(toBar),
      hours: hourKeys.map((key) => toBar(hourBucket(key).t[id])),
      parts,
    };
  });

  const incidents: IncidentView[] = input.incidents.map((row) => ({
    subject: row.subject as IncidentSubject,
    kind: row.kind as IncidentKind,
    startedAt: new Date(row.started * MINUTE_MS).toISOString(),
    endedAt: row.ended === null ? null : new Date(row.ended * MINUTE_MS).toISOString(),
    minutes: (row.ended ?? nowMinute + 1) - row.started,
    parts: row.parts ? row.parts.split(',').filter(Boolean) : [],
  }));

  return {
    generatedAt: new Date(nowMinute * MINUTE_MS).toISOString(),
    days: dayKeys.map(dayKeyToIso),
    hours: hourKeys.map((key) => new Date(key * 60 * MINUTE_MS).toISOString()),
    latest: latest
      ? {
          at: new Date(latest.minute * MINUTE_MS).toISOString(),
          fetched: latest.fetched,
          tiles: latestTiles(latest),
          parts: latest.parts,
          diskPercent: latest.diskPercent,
        }
      : null,
    tiles,
    incidents,
  };
}

/** 最新1分のタイル状態。/health が取れなかった分は、外形監視のタイルだけ状態が分かる。 */
function latestTiles(latest: Sample): Record<StatusTileId, PartState> {
  const states = tileStates(latest.parts);
  if (latest.fetched) return states;
  return Object.fromEntries(
    STATUS_TILES.map((id) => [id, isProbeTile(id) ? states[id] : 'unknown']),
  ) as Record<StatusTileId, PartState>;
}

/** テストや seed 用: サンプル列からバケツを作る（本番は cron が1分ずつ足す）。 */
export function bucketsFromSamples(samples: Sample[], keyOf: (minute: number) => number): Map<number, BucketCounts> {
  const map = new Map<number, BucketCounts>();
  for (const sample of samples) {
    const key = keyOf(sample.minute);
    map.set(key, addMinute(map.get(key) ?? emptyBucket(), classifySample(sample)));
  }
  return map;
}
