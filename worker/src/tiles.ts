/**
 * 部品（/health の parts[].id）とステータスページのタイルの対応表。
 *
 * Worker の記録・集計と、サイト側のリアルタイム表示（WebSocket）の両方がこのファイルを
 * 読む。対応を変えるときはここだけを直せばよい。Workers の型には依存させないこと
 * （サイトの astro check からも読まれる）。
 *
 * 部品 ID は bot-tan-core の apps/biorhythm_server/src/healthMonitor.ts の
 * HEALTH_PART_IDS と同じ値。一度公開された ID は変わらない約束（#355）。
 */

export const PART_STATES = ['ok', 'stale', 'down', 'unknown', 'unconfigured'] as const;
export type PartState = (typeof PART_STATES)[number];

export const STATUS_TILES = [
  'upstream',
  'appviewIndexer',
  'appviewApi',
  'llm',
  'pds',
  'frontend',
  'search',
  'fediUpstream',
  'storage',
] as const;
export type StatusTileId = (typeof STATUS_TILES)[number];

/**
 * 以前は記録していたが、いまは記録しないタイル。D1 の daily / hourly の t[...] や incidents の
 * subject に古い記録が残るので、名前だけ覚えておく（集計・表示には使わない）。
 * - fedi: fedibot（Misskey）の独立タイル（bot-tan-com #16）。fedi-bot 部品は Nagi LLM（llm）に移した。
 */
export const RETIRED_TILES = ['fedi'] as const;
export type RetiredTileId = (typeof RETIRED_TILES)[number];

export function isRetiredTile(id: string): id is RetiredTileId {
  return (RETIRED_TILES as readonly string[]).includes(id);
}

export interface PartConfig {
  id: string;
  tile: StatusTileId;
  /**
   * 割合で「取得不可」を停止に数えるか。issue #9 の決定（botServer だけ算入）を引き継ぎ、
   * 旧 botServer タイルの部品だけ true にする。/health と同じ Pi で動くため。
   * search-gateway と disk も Pi にあるが、issue の決定どおり算入しない。
   */
  unreachableIsDown: boolean;
  /**
   * stale が「止まっている」を意味しない部品（ディスク使用率の警告、検索の無料枠切れ）。
   * 割合では stale を正常側に数える。バーの色（ちょっと不調）には出す。
   */
  staleIsUp: boolean;
  /** /health にまだ現れない部品（bot-tan-core 側の追加待ち、または旧構成）。 */
  status: 'live' | 'legacy' | 'proposed';
  /**
   * 状態の出どころ。省略時は 'health'（bot-tan-core の /health の parts[]）。
   * 'probe' は Worker 自身が毎分 URL を外から確認する部品（probes.ts）。/health が取れない分も
   * 確認できるので、取得不可（unreachable）にはならない。WebSocket のリアルタイム表示にも出ない。
   */
  source?: 'health' | 'probe';
  /**
   * タイルの状態に入れるときの上限。'stale' なら、この部品が down でもタイルは「ちょっと不調」まで。
   * 部品そのものの状態・割合・バーは down のまま記録する。
   */
  tileCap?: 'stale';
}

/** 表示順もこの並び。 */
export const PARTS = [
  // 上流（Bluesky 側）: healthMonitor の jetstream タイル。Relay・Jetstream など外部依存の到達性。
  { id: 'upstream-websocket', tile: 'upstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'pds-relay', tile: 'upstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'jetstream-events', tile: 'upstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'appview-jetstream-endpoint', tile: 'upstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'appview-delivery-lag', tile: 'upstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },

  // Nagi AppView Indexer: 取り込み側。bot-reply-index は indexer のハートビートから作られる。
  { id: 'nagi-appview-indexer', tile: 'appviewIndexer', unreachableIsDown: true, staleIsUp: false, status: 'live' },
  { id: 'bot-reply-index', tile: 'appviewIndexer', unreachableIsDown: true, staleIsUp: false, status: 'live' },
  // #274 以前の1プロセス構成（indexer+API）。いまの /health には出ないが、戻ったときに履歴が落ちないように。
  { id: 'nagi-appview', tile: 'appviewIndexer', unreachableIsDown: true, staleIsUp: false, status: 'legacy' },

  // Nagi AppView API: 画面にデータを返す側（api-1 / api-2 を束ねた1部品）。
  { id: 'nagi-appview-api', tile: 'appviewApi', unreachableIsDown: true, staleIsUp: false, status: 'live' },

  // Nagi LLM: botたんの返事を考える側。Ollama と、返事を組み立てて投稿する bot プロセス。
  // botたん3つ（Bluesky / Nagi / Fediverse）はこの順に並べる。どれも Pi で動くので取得不可は停止に数える。
  { id: 'ollama-api', tile: 'llm', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'ollama-placement', tile: 'llm', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'bsky-bot', tile: 'llm', unreachableIsDown: true, staleIsUp: false, status: 'live' },
  { id: 'nagi-bot', tile: 'llm', unreachableIsDown: true, staleIsUp: false, status: 'live' },
  // Fediverse botたん: Misskey で返事やリアクションをする fedi-bot プロセス（自前）。
  // bot-tan-com #16 では独立タイル（fedi）だったが、bsky-bot / nagi-bot と同じ並びにするため llm に移した。
  // 部品の記録（p['fedi-bot']）は部品 ID のままなので、部品の割合・バーは続いている。
  { id: 'fedi-bot', tile: 'llm', unreachableIsDown: true, staleIsUp: false, status: 'live' },

  // 上流（Misskey側）: 接続先の Misskey サーバーとのストリーミング接続。サーバー側の不調を
  // fedi-bot 自身の故障と混同しないよう、別タイル（表示は Nagi LLM の補助）に分ける（bot-tan-core #398 と同じ考え方）。
  // llm には入れないので、Nagi LLM の調子・割合・要約には入らない。
  { id: 'misskey-stream', tile: 'fediUpstream', unreachableIsDown: false, staleIsUp: false, status: 'live' },

  // Nagi PDS: Nagi アカウントのデータ置き場（bot-tan-core #363 で /health に追加）。
  // PDS も Pi で動くので取得不可は停止に数える。
  { id: 'nagi-pds', tile: 'pds', unreachableIsDown: true, staleIsUp: false, status: 'live' },

  // Nagi 検索エンジン: SearXNG gateway と無料枠。無料枠切れ（stale）は翌0時に戻るので停止ではない。
  { id: 'search-gateway', tile: 'search', unreachableIsDown: false, staleIsUp: false, status: 'live' },
  { id: 'search-budget', tile: 'search', unreachableIsDown: false, staleIsUp: true, status: 'live' },

  // Nagi Frontend: 利用者に画面と共有画像を届ける側（bot-tan-com #18）。/health ではなく Worker が外から確認する。
  // クライアント配信: https://nagi.suibari.com/ の到達確認。配信先（いまは Vercel、将来 Workers）に依存しない
  // 外形監視なので、開けなければ停止（down）。Nagi が開けないので重く扱う。
  { id: 'nagi-client', tile: 'frontend', unreachableIsDown: false, staleIsUp: false, status: 'live', source: 'probe' },
  // 共有画像（OG）: https://nagi-og.suibari.com/healthz。止まっても共有カードが既定画像になるだけなので、
  // 部品としては down と記録するが、タイル（と上部の要約）には「ちょっと不調」までしか出さない。
  { id: 'nagi-og', tile: 'frontend', unreachableIsDown: false, staleIsUp: false, status: 'live', source: 'probe', tileCap: 'stale' },

  // ストレージ: Pi のディスク使用率。stale は「容量が減ってきた」警告で、停止ではない。
  { id: 'disk', tile: 'storage', unreachableIsDown: false, staleIsUp: true, status: 'live' },
] as const satisfies readonly PartConfig[];

export type PartId = (typeof PARTS)[number]['id'];

const PART_BY_ID = new Map<string, PartConfig>(PARTS.map((part) => [part.id, part]));

export function partConfig(id: string): PartConfig | undefined {
  return PART_BY_ID.get(id);
}

export function partsOfTile(tile: StatusTileId): PartConfig[] {
  return (PARTS as readonly PartConfig[]).filter((part) => part.tile === tile);
}

export function isProbePart(part: PartConfig): boolean {
  return part.source === 'probe';
}

/**
 * 部品がすべて Worker の外形監視（probe）のタイル。/health が取れなくても状態が分かる。
 * サイトの現在表示も、このタイルだけは WebSocket ではなく Worker の最新記録から出す。
 */
export const PROBE_TILES: readonly StatusTileId[] = STATUS_TILES.filter((tile) => {
  const parts = partsOfTile(tile);
  return parts.length > 0 && parts.every(isProbePart);
});

export function isProbeTile(tile: StatusTileId): boolean {
  return PROBE_TILES.includes(tile);
}

export interface TileRule {
  /** 取得不可を停止として割合の分母・停止に数える。 */
  unreachableAsDown: boolean;
  /** stale を正常側に数える。 */
  staleIsUp: boolean;
}

/**
 * タイルの割合の数え方。部品の性質から決まる。
 * - unreachableIsDown の部品が1つでもあれば、取得不可を停止に数える。
 * - stale が停止を意味しない部品だけで stale になりうるタイル（検索・ストレージ）は stale を正常側に数える。
 *   search-gateway は ok / down / unconfigured しか返さないので、検索タイルの stale は無料枠由来だけ。
 */
export const TILE_RULES: Record<StatusTileId, TileRule> = {
  upstream: { unreachableAsDown: false, staleIsUp: false },
  appviewIndexer: { unreachableAsDown: true, staleIsUp: false },
  appviewApi: { unreachableAsDown: true, staleIsUp: false },
  llm: { unreachableAsDown: true, staleIsUp: false },
  pds: { unreachableAsDown: true, staleIsUp: false },
  // nagi-client は ok / down しか返さないので、タイルの stale は共有画像（OG）由来だけ。
  // OG の不調は Nagi 自体の停止ではないので、割合では正常側に数える。
  frontend: { unreachableAsDown: false, staleIsUp: true },
  fediUpstream: { unreachableAsDown: false, staleIsUp: false },
  search: { unreachableAsDown: false, staleIsUp: true },
  storage: { unreachableAsDown: false, staleIsUp: true },
};

export function partRule(part: PartConfig): TileRule {
  return { unreachableAsDown: part.unreachableIsDown, staleIsUp: part.staleIsUp };
}

const KNOWN_RANK: Partial<Record<PartState, number>> = { ok: 0, stale: 1, down: 2 };

/**
 * 部品の状態からタイルの状態を決める。
 * - ok / stale / down のどれかがあれば、その中で一番悪いもの。
 * - 1つも無ければ unknown（部品が無い・全部 unknown）。全部 unconfigured なら unconfigured。
 *
 * bot-tan-core の worstState は unknown を ok より悪く扱うが、ここでは unknown を
 * 「その部品の情報が無い」として無視する。appview-delivery-lag のように平常時でも
 * unknown を返す部品があり、それだけでタイルを不明にしないため。
 */
export function aggregateTileState(states: readonly PartState[]): PartState {
  let worst: PartState | undefined;
  for (const state of states) {
    const rank = KNOWN_RANK[state];
    if (rank === undefined) continue;
    if (worst === undefined || rank > (KNOWN_RANK[worst] ?? -1)) worst = state;
  }
  if (worst) return worst;
  if (states.length > 0 && states.every((state) => state === 'unconfigured')) return 'unconfigured';
  return 'unknown';
}

function capState(state: PartState | undefined, part: PartConfig): PartState | undefined {
  return part.tileCap === 'stale' && state === 'down' ? 'stale' : state;
}

/** 部品 ID → 状態 の表から、記録上の全タイル（STATUS_TILES）の状態を作る。 */
export function tileStates(parts: Readonly<Record<string, PartState>>): Record<StatusTileId, PartState> {
  const result = {} as Record<StatusTileId, PartState>;
  for (const tile of STATUS_TILES) {
    const states = partsOfTile(tile)
      .map((part) => capState(parts[part.id], part))
      .filter((state): state is PartState => state !== undefined);
    result[tile] = aggregateTileState(states);
  }
  return result;
}

export function isPartState(value: unknown): value is PartState {
  return typeof value === 'string' && (PART_STATES as readonly string[]).includes(value);
}

/**
 * /health の応答（タイル → parts[]）から、部品 ID → 状態 だけを取り出す。
 * 名前・lastError・message・lastOkAt などは読まない（保存も公開もしない）。
 * ID が無い部品は捨てる。同じ ID が重なったら最初のものを使う。
 */
export function extractPartStates(snapshot: unknown): Record<string, PartState> {
  const parts: Record<string, PartState> = {};
  if (!snapshot || typeof snapshot !== 'object') return parts;
  for (const tile of Object.values(snapshot as Record<string, unknown>)) {
    if (!tile || typeof tile !== 'object') continue;
    const list = (tile as { parts?: unknown }).parts;
    if (!Array.isArray(list)) continue;
    for (const part of list) {
      if (!part || typeof part !== 'object') continue;
      const { id, state } = part as { id?: unknown; state?: unknown };
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) continue;
      if (!isPartState(state) || id in parts) continue;
      parts[id] = state;
    }
  }
  return parts;
}

/** storage タイルのディスク使用率（%）だけを取り出す。保存してよい数値はこれだけ。 */
export function extractDiskPercent(snapshot: unknown): number | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const storage = (snapshot as { storage?: { disk?: { usedPercent?: unknown } } }).storage;
  const value = storage?.disk?.usedPercent;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value * 10) / 10
    : null;
}
