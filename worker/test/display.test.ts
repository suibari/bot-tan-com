import { describe, expect, it } from 'vitest';
import { advanceRuns, classifySample, observe, type RunState } from '../src/aggregate';
import { bucketsFromSamples, buildHistory } from '../src/history';
import { PARTS, STATUS_TILES, tileStates, type PartState } from '../src/tiles';
import { AUXILIARY_TILES, auxiliaryTilesOf, DISPLAY_TILES, summaryState } from '../../src/lib/statusTiles';

const partsWith = (overrides: Record<string, PartState> = {}): Record<string, PartState> => ({
  ...Object.fromEntries(PARTS.filter((part) => part.status === 'live').map((part) => [part.id, 'ok' as const])),
  ...overrides,
});

const searchTrouble: [string, Record<string, PartState>, PartState][] = [
  ['無料枠切れ', { 'search-budget': 'stale' }, 'stale'],
  ['gateway 停止', { 'search-gateway': 'down' }, 'down'],
];

describe('サイトでの見せ方（記録側は変えない）', () => {
  it('独立したカードは検索を除く6枚で、検索は Nagi LLM の中に入る', () => {
    expect(DISPLAY_TILES).toEqual(['upstream', 'appviewIndexer', 'appviewApi', 'llm', 'pds', 'storage']);
    expect(auxiliaryTilesOf('llm')).toEqual(['search']);
    for (const id of DISPLAY_TILES) if (id !== 'llm') expect(auxiliaryTilesOf(id)).toEqual([]);
  });

  it('記録上のタイルは、カードか補助のどちらかで必ず1回だけ表示される', () => {
    const shown = DISPLAY_TILES.flatMap((id) => [id, ...auxiliaryTilesOf(id)]);
    expect([...shown].sort()).toEqual([...STATUS_TILES].sort());
    expect(Object.keys(AUXILIARY_TILES)).toEqual(['search']);
  });

  it.each(searchTrouble)('検索だけの不調（%s）は要約と Nagi LLM を悪くしない', (_, overrides, searchState) => {
    const tiles = tileStates(partsWith(overrides));
    expect(tiles.search).toBe(searchState);
    expect(tiles.llm).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('カードのあるタイルの不調は、これまでどおり要約に出る', () => {
    for (const id of DISPLAY_TILES) {
      const part = PARTS.find((entry) => entry.tile === id && entry.status === 'live')!;
      expect(summaryState(tileStates(partsWith({ [part.id]: 'stale' }))), id).toBe('stale');
      expect(summaryState(tileStates(partsWith({ [part.id]: 'down', 'search-budget': 'stale' }))), id).toBe('down');
    }
  });

  it('状態が分からないときは要約も unknown。検索だけ分かっていても元気とは言わない', () => {
    expect(summaryState(null)).toBe('unknown');
    expect(summaryState(tileStates({}))).toBe('unknown');
    expect(summaryState(tileStates({ 'search-gateway': 'ok' }))).toBe('unknown');
  });
});

describe('検索の記録は独立したまま', () => {
  it.each(searchTrouble)('検索の不調（%s）は search の分・障害として残り、llm には入らない', (_, overrides, state) => {
    const parts = partsWith(overrides);
    const classes = classifySample({ fetched: true, parts });
    expect(classes.tiles).toMatchObject({ search: state, llm: 'ok' });

    let runs: RunState = {};
    runs = advanceRuns(runs, 100, observe({ fetched: true, parts })).state;
    const { actions } = advanceRuns(runs, 101, observe({ fetched: true, parts }));
    expect(actions).toEqual([
      { type: 'open', subject: 'search', started: 100, kind: state, parts: Object.keys(overrides) },
    ]);
  });

  it('履歴 API は search を1タイルとして返し続け、llm の割合と部品は変わらない', () => {
    const nowMinute = Math.floor(Date.parse('2026-12-21T00:00:00Z') / 60000);
    const samples = Array.from({ length: 20 }, (_, i) => ({
      minute: nowMinute - 19 + i,
      fetched: true,
      parts: partsWith({ 'search-gateway': 'down' }),
      diskPercent: 40,
    }));
    const res = buildHistory({
      nowMinute,
      daily: bucketsFromSamples(samples, () => 20261221),
      hourly: new Map(),
      latest: samples.at(-1)!,
      incidents: [],
    });
    expect(res.tiles.map((tile) => tile.id)).toEqual([...STATUS_TILES]);
    const search = res.tiles.find((tile) => tile.id === 'search')!;
    expect(search.uptime90.percent).toBe(0);
    expect(search.parts.map((part) => part.id)).toEqual(['search-gateway', 'search-budget']);
    const llm = res.tiles.find((tile) => tile.id === 'llm')!;
    expect(llm.uptime90.percent).toBe(100);
    expect(llm.parts.map((part) => part.id)).toEqual(['ollama-api', 'ollama-placement', 'bsky-bot', 'nagi-bot']);
  });
});
