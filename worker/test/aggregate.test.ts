import { describe, expect, it } from 'vitest';
import {
  advanceRuns,
  barLevel,
  classifySample,
  jstDayKey,
  lastJstDays,
  observe,
  partUptime,
  tileUptime,
  unixHour,
  unixMinute,
  type Counts,
  type RunState,
  type Sample,
} from '../src/aggregate';

const allOk = (): Record<string, 'ok'> =>
  Object.fromEntries(
    [
      'upstream-websocket',
      'pds-relay',
      'jetstream-events',
      'appview-jetstream-endpoint',
      'appview-delivery-lag',
      'bsky-bot',
      'nagi-bot',
      'nagi-appview-indexer',
      'nagi-appview-api',
      'bot-reply-index',
      'ollama-api',
      'ollama-placement',
      'search-gateway',
      'search-budget',
      'disk',
    ].map((id) => [id, 'ok']),
  ) as Record<string, 'ok'>;

describe('JST の日付境界', () => {
  it('UTC 14:59 は JST 23:59 で同じ日、UTC 15:00 は JST 翌日 0:00', () => {
    const before = unixMinute(Date.parse('2026-12-20T14:59:00Z'));
    const after = unixMinute(Date.parse('2026-12-20T15:00:00Z'));
    expect(jstDayKey(before)).toBe(20261220);
    expect(jstDayKey(after)).toBe(20261221);
  });

  it('年またぎも JST で数える', () => {
    expect(jstDayKey(unixMinute(Date.parse('2026-12-31T15:00:00Z')))).toBe(20270101);
  });

  it('直近 n 日は古い順で、最後がきょう（JST）', () => {
    const minute = unixMinute(Date.parse('2026-12-21T00:30:00Z')); // JST 09:30
    const days = lastJstDays(minute, 3);
    expect(days).toEqual([20261219, 20261220, 20261221]);
  });

  it('時の境界は JST と UTC で一致する（9時間ずれ）', () => {
    const minute = unixMinute(Date.parse('2026-12-20T15:59:00Z'));
    expect(unixHour(minute)).toBe(unixHour(unixMinute(Date.parse('2026-12-20T15:00:00Z'))));
  });
});

describe('日別バーの色', () => {
  const c = (ok: number, stale = 0, down = 0, unreachable = 0, unknown = 0): Counts => [
    ok,
    stale,
    down,
    unreachable,
    unknown,
  ];

  it('down 0分・stale 10分未満は緑', () => {
    expect(barLevel(c(1431, 9))).toBe('ok');
  });
  it('stale 10分以上は黄', () => {
    expect(barLevel(c(1430, 10))).toBe('stale');
  });
  it('down 1〜9分は黄', () => {
    expect(barLevel(c(1431, 0, 9))).toBe('stale');
    expect(barLevel(c(1439, 0, 1))).toBe('stale');
  });
  it('down 10分以上は赤', () => {
    expect(barLevel(c(1430, 0, 10))).toBe('down');
  });
  it('記録が無い日は灰（記録なし）で、正常に見せない', () => {
    expect(barLevel(c(0))).toBe('none');
    // 取得はできたが状態が全部不明（部品が無いタイル）も記録なし
    expect(barLevel(c(0, 0, 0, 0, 1440))).toBe('none');
  });
  it('取得不可 10分以上は斜線。赤の条件が先', () => {
    expect(barLevel(c(1400, 0, 0, 40))).toBe('unreachable');
    expect(barLevel(c(1390, 0, 10, 40))).toBe('down');
  });
  it('取得不可 10分未満は色を変えない', () => {
    expect(barLevel(c(1435, 0, 0, 5))).toBe('ok');
  });
  it('取得不可しか無い日は斜線', () => {
    expect(barLevel(c(0, 0, 0, 3))).toBe('unreachable');
  });
});

describe('割合の分母', () => {
  it('unknown / unconfigured は分母に入れない', () => {
    // ok 90, down 10, 取得不可 0, 不明 900
    const u = tileUptime('upstream', [90, 0, 10, 0, 900]);
    expect(u.total).toBe(100);
    expect(u.ratio).toBeCloseTo(0.9);
  });

  it('上流タイルは取得不可を分母から除く', () => {
    const u = tileUptime('upstream', [100, 0, 0, 50, 0]);
    expect(u).toEqual({ up: 100, total: 100, ratio: 1 });
  });

  it('旧 botServer の部品があるタイル（Indexer / API / LLM / PDS）は取得不可を停止に数える', () => {
    for (const tile of ['appviewIndexer', 'appviewApi', 'llm', 'pds'] as const) {
      const u = tileUptime(tile, [100, 0, 0, 50, 0]);
      expect(u.total).toBe(150);
      expect(u.up).toBe(100);
    }
  });

  it('ストレージと検索は stale を停止に数えない（取得不可も分母に入れない）', () => {
    expect(tileUptime('storage', [10, 90, 0, 30, 0])).toEqual({ up: 100, total: 100, ratio: 1 });
    expect(tileUptime('search', [10, 80, 10, 0, 0]).ratio).toBeCloseTo(0.9);
  });

  it('ほかのタイルは stale を正常に数えない', () => {
    expect(tileUptime('llm', [90, 10, 0, 0, 0]).ratio).toBeCloseTo(0.9);
  });

  it('分母が 0 なら null（「—%」）。100% にしない', () => {
    expect(tileUptime('pds', [0, 0, 0, 0, 1440]).ratio).toBeNull();
    expect(tileUptime('upstream', [0, 0, 0, 1440, 0]).ratio).toBeNull();
    // 取得不可だけの期間は、停止に数えるタイルでも 0% にしない
    expect(tileUptime('llm', [0, 0, 0, 1440, 0]).ratio).toBeNull();
  });

  it('部品の割合も部品の性質で数える', () => {
    expect(partUptime('bsky-bot', [10, 0, 0, 10, 0]).ratio).toBeCloseTo(0.5);
    expect(partUptime('ollama-api', [10, 0, 0, 10, 0]).ratio).toBe(1);
    expect(partUptime('disk', [0, 10, 0, 0, 0]).ratio).toBe(1);
    expect(partUptime('search-gateway', [0, 0, 10, 0, 0]).ratio).toBe(0);
  });
});

describe('取得不可の扱い', () => {
  it('取得不可は監視中の全タイル・部品を unreachable にし、down とは塗らない', () => {
    const classes = classifySample({ fetched: false, parts: {} });
    // Nagi Frontend は Worker が外から確認するので、/health の取得不可とは無関係（ここでは結果が無いので不明）。
    const { frontend, ...healthTiles } = classes.tiles;
    expect(frontend).toBe('unknown');
    expect(Object.values(healthTiles).every((cls) => cls === 'unreachable')).toBe(true);
    expect(classes.parts['bsky-bot']).toBe('unreachable');
    // Fediverse botたん（Nagi LLM の部品）と上流（Misskey側）も live なので、取得不可に数える。
    expect(classes.tiles.llm).toBe('unreachable');
    expect(classes.tiles.fediUpstream).toBe('unreachable');
    // 記録しなくなった fedi タイルには、もう何も数えない。
    expect(Object.keys(classes.tiles)).not.toContain('fedi');
    expect(classes.parts['fedi-bot']).toBe('unreachable');
    expect(classes.parts['misskey-stream']).toBe('unreachable');
  });

  it('Nagi PDS も取得不可を停止に数える。監視前の「不明」だけの日は割合に入れない', () => {
    const classes = classifySample({ fetched: false, parts: {} });
    expect(classes.tiles.pds).toBe('unreachable');
    expect(classes.parts['nagi-pds']).toBe('unreachable');
    expect(tileUptime('pds', [1430, 0, 0, 10, 0])).toMatchObject({ up: 1430, total: 1440 });
    expect(tileUptime('pds', [0, 0, 0, 0, 1440]).ratio).toBeNull();
  });

  it('取得不可は fetch だけを悪い状態にし、タイルの障害にはしない', () => {
    const obs = observe({ fetched: false, parts: {} });
    expect(Object.keys(obs)).toEqual(['fetch']);
    expect(obs.fetch?.bad).toBe('unreachable');
  });
});

describe('障害（2分以上継続）', () => {
  const minute = 1000;
  const sample = (parts: Record<string, string>, fetched = true): Pick<Sample, 'fetched' | 'parts'> => ({
    fetched,
    parts: parts as Sample['parts'],
  });

  it('1分だけの down は障害にしない', () => {
    let state: RunState = {};
    let r = advanceRuns(state, minute, observe(sample({ ...allOk(), 'ollama-api': 'down' })));
    expect(r.actions).toEqual([]);
    state = r.state;
    r = advanceRuns(state, minute + 1, observe(sample(allOk())));
    expect(r.actions).toEqual([]);
    expect(r.state.llm).toBeUndefined();
  });

  it('2分続いたら開始時刻で障害を開き、戻った分で閉じる', () => {
    let state: RunState = {};
    let r = advanceRuns(state, minute, observe(sample({ ...allOk(), 'ollama-api': 'down' })));
    state = r.state;
    r = advanceRuns(state, minute + 1, observe(sample({ ...allOk(), 'ollama-api': 'down' })));
    expect(r.actions).toEqual([{ type: 'open', subject: 'llm', started: minute, kind: 'down', parts: ['ollama-api'] }]);
    state = r.state;
    r = advanceRuns(state, minute + 2, observe(sample(allOk())));
    expect(r.actions).toEqual([{ type: 'close', subject: 'llm', started: minute, ended: minute + 2 }]);
  });

  it('stale から down に悪化したら種類を更新する', () => {
    let state: RunState = {};
    for (let i = 0; i < 2; i += 1) {
      state = advanceRuns(state, minute + i, observe(sample({ ...allOk(), 'nagi-appview-api': 'stale' }))).state;
    }
    const r = advanceRuns(state, minute + 2, observe(sample({ ...allOk(), 'nagi-appview-api': 'down' })));
    expect(r.actions).toEqual([
      { type: 'update', subject: 'appviewApi', started: minute, kind: 'down', parts: ['nagi-appview-api'] },
    ]);
  });

  it('取得不可が2分続くと fetch の障害になる', () => {
    let state: RunState = {};
    state = advanceRuns(state, minute, observe(sample({}, false))).state;
    const r = advanceRuns(state, minute + 1, observe(sample({}, false)));
    expect(r.actions).toEqual([{ type: 'open', subject: 'fetch', started: minute, kind: 'unreachable', parts: [] }]);
  });

  it('取得不可の分はタイルの区間を延ばしも閉じもしない', () => {
    let state: RunState = {};
    state = advanceRuns(state, minute, observe(sample({ ...allOk(), disk: 'down' }))).state;
    state = advanceRuns(state, minute + 1, observe(sample({}, false))).state;
    expect(state.storage?.since).toBe(minute);
    const r = advanceRuns(state, minute + 2, observe(sample({ ...allOk(), disk: 'down' })));
    expect(r.actions[0]).toMatchObject({ type: 'open', subject: 'storage', started: minute });
  });
});
