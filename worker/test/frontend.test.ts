import { describe, expect, it, vi } from 'vitest';
import { advanceRuns, classifySample, observe, partUptime, tileUptime, type RunState } from '../src/aggregate';
import { bucketsFromSamples, buildHistory } from '../src/history';
import { PROBE_RETRY_DELAY_MS, PROBES, runProbe, runProbes } from '../src/probes';
import { sampleRow, withProbes } from '../src/recorder';
import { PARTS, PROBE_TILES, TILE_RULES, tileStates, type PartState } from '../src/tiles';
import { summaryState } from '../../src/lib/statusTiles';

const partsWith = (overrides: Record<string, PartState> = {}): Record<string, PartState> => ({
  ...Object.fromEntries(PARTS.filter((part) => part.status === 'live').map((part) => [part.id, 'ok' as const])),
  ...overrides,
});

const client = PROBES.find((probe) => probe.part === 'nagi-client')!;
const og = PROBES.find((probe) => probe.part === 'nagi-og')!;

const depsWith = (...responses: (Response | Error)[]) => {
  const fetch = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  const wait = vi.fn(async () => {});
  return { fetch, wait };
};

describe('Nagi Frontend の部品', () => {
  it('クライアント配信と共有画像（OG）の2部品で、どちらも Worker の外形監視', () => {
    const parts = PARTS.filter((part) => part.tile === 'frontend');
    expect(parts.map((part) => [part.id, part.status, (part as { source?: string }).source])).toEqual([
      ['nagi-client', 'live', 'probe'],
      ['nagi-og', 'live', 'probe'],
    ]);
    expect(PROBE_TILES).toEqual(['frontend']);
    expect(PROBES.map((probe) => [probe.part, probe.url])).toEqual([
      ['nagi-client', 'https://nagi.suibari.com/'],
      ['nagi-og', 'https://nagi-og.suibari.com/healthz'],
    ]);
  });

  it('OG の停止はタイルを「ちょっと不調」までにし、要約でも止まったとは言わない', () => {
    const tiles = tileStates(partsWith({ 'nagi-og': 'down' }));
    expect(tiles.frontend).toBe('stale');
    expect(summaryState(tiles)).toBe('stale');
  });

  it('クライアント配信の停止は重く扱う（タイルも要約も止まってる）', () => {
    const tiles = tileStates(partsWith({ 'nagi-client': 'down' }));
    expect(tiles.frontend).toBe('down');
    expect(summaryState(tiles)).toBe('down');
  });

  it('Nagi Frontend の不調は、ほかの Nagi のタイルを悪くしない', () => {
    const tiles = tileStates(partsWith({ 'nagi-client': 'down', 'nagi-og': 'down' }));
    for (const id of ['appviewIndexer', 'appviewApi', 'llm', 'pds'] as const) expect(tiles[id]).toBe('ok');
  });

  it('割合: タイルは OG の停止を正常側に数え、OG 部品自身の割合には停止として入る', () => {
    expect(TILE_RULES.frontend).toEqual({ unreachableAsDown: false, staleIsUp: true });
    // 1日のうち OG が 60 分止まった（タイルは stale として数えられる）。
    expect(tileUptime('frontend', [1380, 60, 0, 0, 0]).ratio).toBe(1);
    expect(partUptime('nagi-og', [1380, 0, 60, 0, 0]).ratio).toBeCloseTo(1380 / 1440);
    // クライアント配信が止まった分はタイルの割合も下げる。
    expect(tileUptime('frontend', [1380, 0, 60, 0, 0]).ratio).toBeCloseTo(1380 / 1440);
  });
});

describe('外形監視の取得', () => {
  it('クライアント配信は 2xx なら ok（本文は読まない）', async () => {
    const deps = depsWith(new Response('<html></html>', { status: 200 }));
    await expect(runProbe(client, deps)).resolves.toBe('ok');
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    expect(deps.wait).not.toHaveBeenCalled();
  });

  it('失敗したら5秒待って1回だけ再試行し、成功すれば ok', async () => {
    const deps = depsWith(new Error('network'), new Response('ok', { status: 200 }));
    await expect(runProbe(client, deps)).resolves.toBe('ok');
    expect(deps.wait).toHaveBeenCalledWith(PROBE_RETRY_DELAY_MS);
    expect(deps.fetch).toHaveBeenCalledTimes(2);
  });

  it('再試行も失敗したら down（取得不可ではない）。3回目はしない', async () => {
    const deps = depsWith(new Response('', { status: 502 }), new Response('', { status: 503 }));
    await expect(runProbe(client, deps)).resolves.toBe('down');
    expect(deps.fetch).toHaveBeenCalledTimes(2);
  });

  it('OG は本文が "ok" のときだけ ok', async () => {
    await expect(runProbe(og, depsWith(new Response('ok\n', { status: 200 })))).resolves.toBe('ok');
    await expect(
      runProbe(og, depsWith(new Response('<html>tunnel error</html>', { status: 200 }), new Response('ng', { status: 200 }))),
    ).resolves.toBe('down');
  });

  it('2部品をまとめて部品 ID → 状態にする', async () => {
    const fetch = vi.fn(async (url: string) =>
      url === og.url ? new Response('', { status: 530 }) : new Response('<html></html>', { status: 200 }),
    );
    const result = await runProbes({ fetch, wait: async () => {} });
    expect(result).toEqual({ 'nagi-client': 'ok', 'nagi-og': 'down' });
  });
});

describe('/health が取れない分も、外形監視は記録する', () => {
  const probes: Record<string, PartState> = { 'nagi-client': 'ok', 'nagi-og': 'down' };
  const unreachable = withProbes({ minute: 100, fetched: false, parts: {}, diskPercent: null }, probes);

  it('Nagi Frontend は取れた状態で数え、ほかは取得不可', () => {
    const classes = classifySample(unreachable);
    expect(classes.tiles.frontend).toBe('stale');
    expect(classes.parts['nagi-client']).toBe('ok');
    expect(classes.parts['nagi-og']).toBe('down');
    expect(classes.tiles.llm).toBe('unreachable');
    expect(classes.parts['bsky-bot']).toBe('unreachable');
  });

  it('生データにも外形監視の結果だけは残す（無ければ NULL のまま）', () => {
    expect(sampleRow(unreachable)).toEqual([100, 0, JSON.stringify(probes), null]);
    expect(sampleRow({ minute: 100, fetched: false, parts: {}, diskPercent: null })).toEqual([100, 0, null, null]);
  });

  it('OG が2分止まると Nagi Frontend の「ちょっと不調」の障害になる（/health の取得不可と並んで）', () => {
    let runs: RunState = {};
    runs = advanceRuns(runs, 100, observe(unreachable)).state;
    const { actions } = advanceRuns(runs, 101, observe(unreachable));
    expect(actions).toEqual([
      { type: 'open', subject: 'fetch', started: 100, kind: 'unreachable', parts: [] },
      { type: 'open', subject: 'frontend', started: 100, kind: 'stale', parts: ['nagi-og'] },
    ]);
  });

  it('クライアント配信が止まると Nagi Frontend の「止まってた」の障害になる', () => {
    const parts = partsWith({ 'nagi-client': 'down' });
    let runs: RunState = {};
    runs = advanceRuns(runs, 100, observe({ fetched: true, parts })).state;
    const { actions } = advanceRuns(runs, 101, observe({ fetched: true, parts }));
    expect(actions).toEqual([{ type: 'open', subject: 'frontend', started: 100, kind: 'down', parts: ['nagi-client'] }]);
  });

  it('外形監視の結果が無い分（Worker 更新前）は、Nagi Frontend の区間を延ばしも閉じもしない', () => {
    const obs = observe({ fetched: true, parts: {} });
    expect(obs.frontend).toBeUndefined();
    expect(observe({ fetched: false, parts: {} }).frontend).toBeUndefined();
  });

  it('履歴 API: 最新の分が取得不可でも、Nagi Frontend の現在状態は出す', () => {
    const nowMinute = 100;
    const res = buildHistory({
      nowMinute,
      daily: bucketsFromSamples([unreachable], () => 19700101),
      hourly: new Map(),
      latest: unreachable,
      incidents: [],
    });
    expect(res.latest?.tiles.frontend).toBe('stale');
    expect(res.latest?.tiles.llm).toBe('unknown');
    expect(res.latest?.parts).toEqual(probes);
    const frontend = res.tiles.find((tile) => tile.id === 'frontend')!;
    expect(frontend.parts.map((part) => part.id)).toEqual(['nagi-client', 'nagi-og']);
  });
});
