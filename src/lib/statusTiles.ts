/**
 * How the site shows the recorder's tiles. Display only: which probe belongs to
 * which tile, how minutes are counted and what gets recorded all stay in
 * worker/src/tiles.ts, which the history worker is built from. Nothing under
 * worker/src may import this file.
 */
import { aggregateTileState, STATUS_TILES, type PartState, type StatusTileId } from '../../worker/src/tiles';

/**
 * Tiles that are still recorded on their own but shown inside another tile's
 * details, because they only assist it. The web search is there to look things
 * up while a reply is being written, so trouble with it must not colour the LLM
 * tile or the one-line summaries.
 *
 * The Misskey server Bot-tan on the Fediverse (fedi-bot, one of the three
 * Bot-tan parts of the LLM tile) talks to is upstream of us, like Bluesky is
 * for Nagi. Its trouble is shown inside the LLM tile's details, kept apart
 * from the tile's own state so a Misskey outage is never read as Bot-tan
 * breaking.
 */
export const AUXILIARY_TILES = { search: 'llm', fediUpstream: 'llm' } as const satisfies Partial<Record<StatusTileId, StatusTileId>>;
export type AuxiliaryTileId = keyof typeof AUXILIARY_TILES;
export type DisplayTileId = Exclude<StatusTileId, AuxiliaryTileId>;

export const AUXILIARY_TILE_IDS = Object.keys(AUXILIARY_TILES) as AuxiliaryTileId[];

export function isAuxiliaryTile(id: string): id is AuxiliaryTileId {
  return Object.hasOwn(AUXILIARY_TILES, id);
}

/** The tiles that get a card of their own, in order. */
export const DISPLAY_TILES = STATUS_TILES.filter((id): id is DisplayTileId => !isAuxiliaryTile(id));

/** The auxiliary tiles shown inside this tile's details. */
export function auxiliaryTilesOf(host: DisplayTileId): AuxiliaryTileId[] {
  return AUXILIARY_TILE_IDS.filter((id) => AUXILIARY_TILES[id] === host);
}

export type SummaryState = 'ok' | 'stale' | 'down' | 'unknown';

/** One state for the whole page: the worst of the tiles with a card. Auxiliary tiles do not count. */
export function summaryState(tiles: Readonly<Record<StatusTileId, PartState>> | null | undefined): SummaryState {
  if (!tiles) return 'unknown';
  const state = aggregateTileState(DISPLAY_TILES.map((id) => tiles[id]));
  return state === 'unconfigured' ? 'unknown' : state;
}
