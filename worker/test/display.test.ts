import { describe, expect, it } from 'vitest';
import { advanceRuns, classifySample, observe, type BucketCounts, type RunState } from '../src/aggregate';
import { bucketsFromSamples, buildHistory } from '../src/history';
import { isRetiredTile, PARTS, RETIRED_TILES, STATUS_TILES, tileStates, type PartState } from '../src/tiles';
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
  it('独立したカードは補助を除く7枚で、検索と上流（Misskey側）は Nagi LLM の中に入る', () => {
    // fedibot の独立カードは無い（Fediverse botたんは Nagi LLM の部品）。
    expect(DISPLAY_TILES).toEqual(['upstream', 'appviewIndexer', 'appviewApi', 'llm', 'pds', 'frontend', 'storage']);
    expect(auxiliaryTilesOf('llm')).toEqual(['search', 'fediUpstream']);
    for (const id of DISPLAY_TILES) if (id !== 'llm') expect(auxiliaryTilesOf(id)).toEqual([]);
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
    expect(llm.parts.map((part) => part.id)).toEqual(['ollama-api', 'ollama-placement', 'bsky-bot', 'nagi-bot', 'fedi-bot']);
  });
});

describe('Fediverse botたん（fedi-bot）は Nagi LLM の botたん3つの並び', () => {
  const llmParts = PARTS.filter((part) => part.tile === 'llm');
  const bots = llmParts.filter((part) => part.id.endsWith('-bot'));

  it('Bluesky → Nagi → Fediverse の順に、同じカード・同じ数え方で並ぶ', () => {
    expect(llmParts.map((part) => part.id)).toEqual(['ollama-api', 'ollama-placement', 'bsky-bot', 'nagi-bot', 'fedi-bot']);
    expect(bots.map((part) => [part.id, part.unreachableIsDown, part.staleIsUp, part.status])).toEqual([
      ['bsky-bot', true, false, 'live'],
      ['nagi-bot', true, false, 'live'],
      ['fedi-bot', true, false, 'live'],
    ]);
  });

  it('上流（misskey-stream）は fediUpstream のまま。外部なので取得不可を停止に数えない', () => {
    expect(PARTS.filter((part) => part.tile === 'fediUpstream').map((part) => [part.id, part.unreachableIsDown, part.status])).toEqual([
      ['misskey-stream', false, 'live'],
    ]);
  });

  it('fedi タイルはもう記録しない（RETIRED_TILES）', () => {
    expect(STATUS_TILES).not.toContain('fedi');
    expect(RETIRED_TILES).toEqual(['fedi']);
    expect(Object.keys(tileStates(partsWith()))).not.toContain('fedi');
  });

  it('どちらも ok なら Nagi LLM・上流とも ok で、要約も ok', () => {
    const tiles = tileStates(partsWith());
    expect(tiles.llm).toBe('ok');
    expect(tiles.fediUpstream).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('Misskey サーバー側の不調は上流に出て、Nagi LLM と要約を悪くしない', () => {
    const tiles = tileStates(partsWith({ 'fedi-bot': 'ok', 'misskey-stream': 'down' }));
    expect(tiles.fediUpstream).toBe('down');
    expect(tiles.llm).toBe('ok');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('fedi-bot 自身の停止は、bsky-bot / nagi-bot と同じく Nagi LLM と要約に出る', () => {
    for (const id of ['bsky-bot', 'nagi-bot', 'fedi-bot']) {
      const tiles = tileStates(partsWith({ [id]: 'down' }));
      expect(tiles.llm, id).toBe('down');
      expect(tiles.fediUpstream, id).toBe('ok');
      expect(summaryState(tiles), id).toBe('down');
    }
  });

  it('使っていない設定（unconfigured）は Nagi LLM を悪くしない', () => {
    const tiles = tileStates(partsWith({ 'fedi-bot': 'unconfigured', 'misskey-stream': 'unconfigured' }));
    expect(tiles.llm).toBe('ok');
    expect(tiles.fediUpstream).toBe('unconfigured');
    expect(summaryState(tiles)).toBe('ok');
  });

  it('fedi-bot の障害は llm、上流の障害は fediUpstream として記録される', () => {
    const run = (parts: Record<string, PartState>) => {
      let runs: RunState = {};
      runs = advanceRuns(runs, 100, observe({ fetched: true, parts })).state;
      return advanceRuns(runs, 101, observe({ fetched: true, parts })).actions;
    };
    expect(run(partsWith({ 'fedi-bot': 'down' }))).toEqual([
      { type: 'open', subject: 'llm', started: 100, kind: 'down', parts: ['fedi-bot'] },
    ]);
    expect(run(partsWith({ 'misskey-stream': 'down' }))).toEqual([
      { type: 'open', subject: 'fediUpstream', started: 100, kind: 'down', parts: ['misskey-stream'] },
    ]);
  });

  it('記録しなくなった fedi の区間が残っていたら、次の1分で閉じる', () => {
    const prev: RunState = {
      fedi: { since: 90, last: 99, kind: 'down', parts: ['fedi-bot'], incident: true },
      llm: { since: 99, last: 99, kind: 'down', parts: ['nagi-bot'], incident: false },
    };
    const { state, actions } = advanceRuns(prev, 100, observe({ fetched: true, parts: partsWith() }));
    expect(actions).toEqual([{ type: 'close', subject: 'fedi', started: 90, ended: 100 }]);
    expect(state).toEqual({});
    // 取得不可の分でも閉じる（fedi はもう観測されないので、待っても戻らない）。
    const offline = advanceRuns({ fedi: prev.fedi }, 100, observe({ fetched: false, parts: {} }));
    expect(offline.actions).toEqual([{ type: 'close', subject: 'fedi', started: 90, ended: 100 }]);
    expect(offline.state.fedi).toBeUndefined();
  });

  it('履歴 API: fedi-bot の部品の記録は部品 ID のまま Nagi LLM の中に出る', () => {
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
    // 部品が /health に出る前の記録だけなら、部品は出るが割合は null。
    const { 'fedi-bot': _bot, 'misskey-stream': _stream, ...withoutFedi } = partsWith();
    const before = build(withoutFedi);
    expect(before.tiles.map((tile) => tile.id)).not.toContain('fedi');
    const fediBefore = before.tiles.find((tile) => tile.id === 'llm')!.parts.find((part) => part.id === 'fedi-bot')!;
    expect(fediBefore.uptime90.percent).toBeNull();

    const after = build(partsWith({ 'fedi-bot': 'down' }));
    const llm = after.tiles.find((tile) => tile.id === 'llm')!;
    expect(llm.parts.find((part) => part.id === 'fedi-bot')!.uptime90.percent).toBe(0);
    expect(llm.uptime90.percent).toBe(0);
    expect(after.tiles.find((tile) => tile.id === 'fediUpstream')!.parts.map((part) => part.id)).toEqual(['misskey-stream']);
  });

  it('移す前の日別記録（t.fedi 入り）を読んでも、部品の記録はそのまま続き、t.fedi は使わない', () => {
    const nowMinute = Math.floor(Date.parse('2026-12-21T00:00:00Z') / 60000);
    const old = { t: { llm: [100, 0, 0, 0, 0], fedi: [100, 0, 0, 0, 0] }, p: { 'fedi-bot': [90, 0, 10, 0, 0] } } as unknown as BucketCounts;
    const res = buildHistory({ nowMinute, daily: new Map([[20261221, old]]), hourly: new Map(), latest: null, incidents: [] });
    const llm = res.tiles.find((tile) => tile.id === 'llm')!;
    expect(llm.uptime90.percent).toBe(100);
    expect(llm.parts.find((part) => part.id === 'fedi-bot')!.uptime90.percent).toBe(90);
    expect(res.tiles.map((tile) => tile.id)).not.toContain('fedi');
  });

  it('fedi の古い障害行は subject のまま返す（サイトは名前だけ出す）', () => {
    const nowMinute = 200;
    const res = buildHistory({
      nowMinute,
      daily: new Map(),
      hourly: new Map(),
      latest: null,
      incidents: [{ subject: 'fedi', started: 100, ended: 110, kind: 'down', parts: 'fedi-bot' }],
    });
    expect(res.incidents[0]).toMatchObject({ subject: 'fedi', minutes: 10, parts: ['fedi-bot'] });
    expect(isRetiredTile(res.incidents[0]!.subject)).toBe(true);
  });
});
