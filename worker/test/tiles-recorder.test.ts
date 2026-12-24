import { describe, expect, it, vi } from 'vitest';
import { classifySample, jstDayKey } from '../src/aggregate';
import { buildHistory, bucketsFromSamples } from '../src/history';
import { fetchSample, planMinute, sampleRow, RETRY_DELAY_MS } from '../src/recorder';
import { aggregateTileState, extractPartStates, partConfig, PARTS, STATUS_TILES, tileStates } from '../src/tiles';

/** 2026-12-21 時点の本番 /health と同じ形（文言は抜粋）。 */
const health = {
  checkedAt: '2026-12-20T23:51:31.718Z',
  jetstream: {
    state: 'ok',
    parts: [
      { id: 'upstream-websocket', name: 'Upstream WebSocket', group: 'shared', state: 'ok', lastOkAt: '2026-12-20T23:51:00Z' },
      { id: 'pds-relay', name: 'PDS → Relay', group: 'shared', state: 'ok' },
      { id: 'jetstream-events', name: 'Jetstream events', group: 'bsky', state: 'ok' },
      { id: 'appview-jetstream-endpoint', name: 'AppView 接続先: jetstream1.us-east.bsky.network', group: 'nagi', state: 'ok' },
      { id: 'appview-delivery-lag', name: 'AppView 配送遅延', group: 'nagi', state: 'unknown', message: 'secret message' },
    ],
  },
  botServer: {
    state: 'stale',
    parts: [
      { id: 'bsky-bot', name: 'Bluesky botたん', group: 'bsky', state: 'ok' },
      { id: 'nagi-bot', name: 'Nagi botたん', group: 'nagi', state: 'ok' },
      { id: 'nagi-appview-indexer', name: 'Nagi AppView indexer', group: 'nagi', state: 'ok' },
      { id: 'nagi-appview-api', name: 'Nagi AppView API', group: 'nagi', state: 'stale', lastError: 'api-1: SECRET-ERROR' },
      { id: 'bot-reply-index', name: 'botたん返信の反映', group: 'nagi', state: 'ok' },
      { id: 'nagi-pds', name: 'Nagi PDS', group: 'nagi', state: 'ok', lastOkAt: '2026-12-21T01:58:58.935Z' },
    ],
  },
  localLlm: {
    state: 'ok',
    parts: [
      { id: 'ollama-api', name: 'Ollama API', state: 'ok' },
      { id: 'ollama-placement', name: 'Ollama モデル配置', state: 'ok', message: 'CPU 0% / GPU 100%' },
    ],
  },
  webSearch: {
    state: 'ok',
    parts: [
      { id: 'search-gateway', name: '検索 gateway', state: 'ok' },
      { id: 'search-budget', name: '検索の無料枠', state: 'ok', message: '今日 brave 3/66' },
    ],
  },
  storage: {
    state: 'ok',
    parts: [{ id: 'disk', name: 'Disk', state: 'ok' }],
    disk: { totalBytes: 250372313088, usedBytes: 93765656576, availableBytes: 156606656512, usedPercent: 37.450489400976046 },
  },
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('部品 → タイル対応', () => {
  it('本番 /health の16部品はすべて、どこか1つのタイルに入る', () => {
    const ids = Object.keys(extractPartStates(health));
    expect(ids).toHaveLength(16);
    for (const id of ids) expect(partConfig(id)?.tile, id).toBeDefined();
  });

  it('対応表', () => {
    const map = Object.fromEntries(PARTS.map((part) => [part.id, part.tile]));
    expect(map).toMatchObject({
      'upstream-websocket': 'upstream',
      'pds-relay': 'upstream',
      'jetstream-events': 'upstream',
      'appview-jetstream-endpoint': 'upstream',
      'appview-delivery-lag': 'upstream',
      'nagi-appview-indexer': 'appviewIndexer',
      'bot-reply-index': 'appviewIndexer',
      'nagi-appview-api': 'appviewApi',
      'ollama-api': 'llm',
      'ollama-placement': 'llm',
      'bsky-bot': 'llm',
      'nagi-bot': 'llm',
      'nagi-pds': 'pds',
      'search-gateway': 'search',
      'search-budget': 'search',
      'fedi-bot': 'llm',
      'misskey-stream': 'fediUpstream',
      disk: 'storage',
    });
  });

  it('Nagi PDS は監視中で、タイルの状態は nagi-pds 部品の状態になる', () => {
    expect(partConfig('nagi-pds')).toMatchObject({ status: 'live', unreachableIsDown: true, staleIsUp: false });
    expect(tileStates({ ...extractPartStates(health), 'nagi-pds': 'down' }).pds).toBe('down');
  });

  it('タイルの状態は、分かっている部品のうち一番悪いもの', () => {
    expect(aggregateTileState(['ok', 'stale', 'unknown'])).toBe('stale');
    expect(aggregateTileState(['ok', 'down', 'stale'])).toBe('down');
    expect(aggregateTileState(['ok', 'unknown'])).toBe('ok');
    expect(aggregateTileState(['unknown', 'unconfigured'])).toBe('unknown');
    expect(aggregateTileState(['unconfigured'])).toBe('unconfigured');
    expect(aggregateTileState([])).toBe('unknown');
  });

  it('本番 /health をタイルにまとめる', () => {
    const tiles = tileStates(extractPartStates(health));
    expect(tiles).toEqual({
      upstream: 'ok',
      appviewIndexer: 'ok',
      appviewApi: 'stale',
      llm: 'ok',
      pds: 'ok',
      // Nagi Frontend は /health ではなく Worker の外形監視なので、/health だけでは不明。
      frontend: 'unknown',
      search: 'ok',
      // この fixture は fedi の部品が /health に出る前（2026-12-21）の形なので、上流（Misskey側）は不明。
      fediUpstream: 'unknown',
      storage: 'ok',
    });
  });

  it('ID が無い・不正な部品と、重複 ID の2つ目は捨てる', () => {
    const parts = extractPartStates({
      a: {
        parts: [
          { name: 'no id', state: 'down' },
          { id: 'Bad Id', state: 'down' },
          { id: 'disk', state: 'ok' },
          { id: 'disk', state: 'down' },
          { id: 'bsky-bot', state: 'weird' },
        ],
      },
    });
    expect(parts).toEqual({ disk: 'ok' });
  });
});

describe('lastError / message を保存しない', () => {
  it('保存する行には部品 ID と状態、ディスク使用率しか入らない', async () => {
    const sample = await fetchSample('https://example.test/health', 100, {
      fetch: async () => jsonResponse(health),
      wait: async () => {},
    });
    const row = sampleRow(sample);
    const text = JSON.stringify(row);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('brave');
    expect(text).not.toContain('GPU');
    expect(text).not.toContain('jetstream1');
    expect(text).not.toContain('lastOkAt');
    expect(row[3]).toBe(37.5);
    const parts = JSON.parse(row[2] as string) as Record<string, string>;
    expect(Object.values(parts).every((state) => ['ok', 'stale', 'down', 'unknown', 'unconfigured'].includes(state))).toBe(true);
  });

  it('集計（daily / hourly）にも文言は入らない', async () => {
    const sample = await fetchSample('https://example.test/health', 100, {
      fetch: async () => jsonResponse(health),
      wait: async () => {},
    });
    const plan = planMinute({ sample, daily: { t: {}, p: {} }, hourly: { t: {}, p: {} }, runs: {} });
    expect(JSON.stringify(plan)).not.toMatch(/SECRET|secret|brave|GPU|jetstream1/);
  });
});

describe('取得と再試行', () => {
  it('失敗したら5秒待って1回だけ再試行し、成功すれば記録する', async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(jsonResponse(health));
    const wait = vi.fn(async () => {});
    const sample = await fetchSample('u', 1, { fetch: fetchMock, wait });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(RETRY_DELAY_MS);
    expect(sample.fetched).toBe(true);
  });

  it('再試行も失敗したら取得不可。3回目はしない', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'x' }, 502));
    const sample = await fetchSample('u', 1, { fetch: fetchMock, wait: async () => {} });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sample).toEqual({ minute: 1, fetched: false, parts: {}, diskPercent: null });
    expect(sampleRow(sample)).toEqual([1, 0, null, null]);
  });
});

describe('履歴 API の組み立て', () => {
  const now = Date.parse('2026-12-21T00:00:00Z'); // JST 09:00
  const nowMinute = Math.floor(now / 60000);

  it('記録が無ければ全バーが記録なし、割合は null', () => {
    const res = buildHistory({ nowMinute, daily: new Map(), hourly: new Map(), latest: null, incidents: [] });
    expect(res.days).toHaveLength(90);
    expect(res.days.at(-1)).toBe('2026-12-21');
    expect(res.tiles.map((tile) => tile.id)).toEqual([...STATUS_TILES]);
    for (const tile of res.tiles) {
      expect(tile.days.every((bar) => bar[0] === 'none')).toBe(true);
      expect(tile.hours).toHaveLength(24);
      expect(tile.hours.every((bar) => bar[0] === 'none')).toBe(true);
      expect(tile.uptime90.percent).toBeNull();
    }
    expect(res.latest).toBeNull();
  });

  it('監視中の部品は記録が無くてもくわしくに出し、旧構成の部品は出さない', () => {
    const res = buildHistory({ nowMinute, daily: new Map(), hourly: new Map(), latest: null, incidents: [] });
    const pds = res.tiles.find((tile) => tile.id === 'pds');
    expect(pds?.parts.map((part) => part.id)).toEqual(['nagi-pds']);
    const indexer = res.tiles.find((tile) => tile.id === 'appviewIndexer');
    expect(indexer?.parts.map((part) => part.id)).toEqual(['nagi-appview-indexer', 'bot-reply-index']);
  });

  it('サンプルから日別の色と割合、障害一覧を返す', () => {
    const samples = Array.from({ length: 60 }, (_, i) => ({
      minute: nowMinute - 59 + i,
      fetched: i < 50 || i >= 55,
      parts: (i >= 20 && i < 35
        ? { ...extractPartStates(health), 'nagi-appview-api': 'down' }
        : { ...extractPartStates(health), 'nagi-appview-api': 'ok' }) as ReturnType<typeof extractPartStates>,
      diskPercent: 40,
    })).map((sample) => (sample.fetched ? sample : { ...sample, parts: {}, diskPercent: null }));

    const daily = bucketsFromSamples(samples, jstDayKey);
    const hourly = bucketsFromSamples(samples, (minute) => Math.floor(minute / 60));
    const res = buildHistory({
      nowMinute,
      daily,
      hourly,
      latest: samples.at(-1)!,
      incidents: [{ subject: 'appviewApi', started: nowMinute - 39, ended: nowMinute - 24, kind: 'down', parts: 'nagi-appview-api' }],
    });

    const api = res.tiles.find((tile) => tile.id === 'appviewApi')!;
    const today = api.days.at(-1)!;
    // JST 08:00-08:59 の 60 分: 正常 40、停止 15、取得不可 5
    expect(today.slice(1)).toEqual([40, 0, 15, 5, 0]);
    expect(today[0]).toBe('down');
    // API は旧 botServer の部品なので取得不可も停止に数える: 40 / 60
    expect(api.uptime90.percent).toBe(66.66);

    const upstream = res.tiles.find((tile) => tile.id === 'upstream')!;
    expect(upstream.uptime90.percent).toBe(100);
    expect(upstream.days.at(-1)![4]).toBe(5);

    expect(res.incidents[0]).toMatchObject({ subject: 'appviewApi', kind: 'down', minutes: 15 });
    expect(res.latest?.tiles.appviewApi).toBe('ok');
    expect(JSON.stringify(res)).not.toMatch(/SECRET|secret|brave/);
  });

  it('全タイル・部品の分類は取得できた分と取得不可の分で数が合う', () => {
    const classes = classifySample({ fetched: true, parts: extractPartStates(health) });
    expect(Object.keys(classes.tiles)).toHaveLength(STATUS_TILES.length);
  });
});
