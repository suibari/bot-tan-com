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
  it('独立したカードは補助を除く7枚で、検索は Nagi LLM、上流（Misskey側）は fedibot の中に入る', () => {
    // fedibot は Nagi LLM の真下（Nagi PDS より前）。
    expect(DISPLAY_TILES).toEqual(['upstream', 'appviewIndexer', 'appviewApi', 'llm', 'fedi', 'pds', 'storage']);
    expect(auxiliaryTilesOf('llm')).toEqual(['search']);
    expect(auxiliaryTilesOf('fedi')).toEqual(['fediUpstream']);
    for (const id of DISPLAY_TILES) if (id !== 'llm' && id !== 'fedi') expect(auxiliaryTilesOf(id)).toEqual([]);
  });

  it('記録上のタイルは、カードか補助のどちらかで必ず1回だけ表示される', () => {
    const shown = DISPLAY_TILES.flatMap((id) => [id, ...auxiliaryTilesOf(id)]);
    expect([...shown].sort()).toEqual([...STATUS_TILES].sort());
    expect(Object.keys(AUXILIARY_TILES)).toEqual(['search', 'fediUpstream']);
  });

  it.each(searchTrouble)('検索だけの不調（%s）は要約と Nagi LLM を悪くしない', (_, overrides, searchState) => {
    const tiles = tileStates(partsWith(overrides));
    expect(tiles.search).toBe(searchState);
    expect(tiles.llm).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('カードのあるタイルの不調は、これまでどおり要約に出る', () => {
    for (const id of DISPLAY_TILES) {
      const part = PARTS.find((entry) => entry.tile === id && entry.status === 'live');
      expect(part, id).toBeDefined();
      if (!part) continue;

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

describe('fedibot（Misskey）タイル', () => {
  const fediParts = PARTS.filter((part) => part.tile === 'fedi' || part.tile === 'fediUpstream');

  it('自前（fedi-bot）と上流（misskey-stream）を別タイルに分け、どちらも監視中（live）', () => {
    expect(fediParts.map((part) => [part.id, part.tile, part.status])).toEqual([
      ['fedi-bot', 'fedi', 'live'],
      ['misskey-stream', 'fediUpstream', 'live'],
    ]);
    // fedi-bot は Pi で動くので取得不可を停止に数える。Misskey サーバーは外部なので数えない。
    expect(fediParts.map((part) => part.unreachableIsDown)).toEqual([true, false]);
  });

  it('どちらも ok なら fedibot・上流とも ok で、要約も ok', () => {
    const tiles = tileStates(partsWith());
    expect(tiles.fedi).toBe('ok');
    expect(tiles.fediUpstream).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('Misskey サーバー側の不調は上流に出て、fedibot と要約を悪くしない', () => {
    const tiles = tileStates(partsWith({ 'fedi-bot': 'ok', 'misskey-stream': 'down' }));
    expect(tiles.fediUpstream).toBe('down');
    expect(tiles.fedi).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('fedi-bot 自身の停止は fedibot に出て、要約にも出る', () => {
    const tiles = tileStates(partsWith({ 'fedi-bot': 'down', 'misskey-stream': 'ok' }));
    expect(tiles.fedi).toBe('down');
    expect(tiles.fediUpstream).toBe('ok');
    expect(summaryState(tiles)).toBe('down');
  });

  it('使っていない設定（unconfigured）は「使ってない」のまま、要約を悪くしない', () => {
    const tiles = tileStates(partsWith({ 'fedi-bot': 'unconfigured', 'misskey-stream': 'unconfigured' }));
    expect(tiles.fedi).toBe('unconfigured');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('上流の障害は fediUpstream として記録され、fedi の障害にはならない', () => {
    const parts = partsWith({ 'fedi-bot': 'ok', 'misskey-stream': 'down' });
    let runs: RunState = {};
    runs = advanceRuns(runs, 100, observe({ fetched: true, parts })).state;
    const { actions } = advanceRuns(runs, 101, observe({ fetched: true, parts }));
    expect(actions).toEqual([
      { type: 'open', subject: 'fediUpstream', started: 100, kind: 'down', parts: ['misskey-stream'] },
    ]);
  });

  it('履歴 API は fedi / fediUpstream の部品を最初から出す（記録の無い期間は「—%」）', () => {
    const nowMinute = Math.floor(Date.parse('2026-12-21T00:00:00Z') / 60000);
    const build = (parts: Record<string, PartState>) => {
      const samples = Array.from({ length: 5 }, (_, i) => ({ minute: nowMinute - 4 + i, fetched: true, parts, diskPercent: 40 }));
      return buildHistory({
        nowMinute,
        daily: bucketsFromSamples(samples, () => 20261221),
        hourly: new Map(),
        latest: samples.at(-1)!,
        incidents: [],
      });
    };
    // Worker 更新前の記録（fedi の部品が無い）だけなら、部品は出るが割合は null。
    const { 'fedi-bot': _bot, 'misskey-stream': _stream, ...withoutFedi } = partsWith();
    const before = build(withoutFedi);
    const fediBefore = before.tiles.find((tile) => tile.id === 'fedi')!;
    expect(fediBefore.parts.map((part) => part.id)).toEqual(['fedi-bot']);
    expect(fediBefore.uptime90.percent).toBeNull();

    const after = build(partsWith());
    const fedi = after.tiles.find((tile) => tile.id === 'fedi')!;
    expect(fedi.parts.map((part) => part.id)).toEqual(['fedi-bot']);
    expect(fedi.uptime90.percent).toBe(100);
    expect(after.tiles.find((tile) => tile.id === 'fediUpstream')!.parts.map((part) => part.id)).toEqual(['misskey-stream']);
  });
});
