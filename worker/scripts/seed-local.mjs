#!/usr/bin/env node
/**
 * 【開発専用】ローカル D1 に、見た目の確認用の作り物の履歴を入れる。
 *
 *   npm run worker:migrate:local   # 先にテーブルを作る
 *   npm run worker:seed:local      # 作り物の履歴を入れる（既存のローカルデータは消える）
 *   npm run worker:seed:local -- --clear   # ローカルの履歴を空にするだけ（「記録なし」の確認用）
 *
 * - 書き込み先は常に `wrangler d1 execute --local`（.wrangler/ 配下のローカル D1）。
 *   --remote は付けないし、付けられない。本番 D1 には絶対に入れないこと。
 * - 本番 Worker のコードには、この作り物を出す経路（fixture 用クエリ等）は無い。
 * - 集計と障害判定は本番と同じ関数（worker/src）で1分ずつ再生して作る。
 *   生データ（samples）は直近2時間だけ入れる（API が読むのは最新1行だけなので）。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = resolve(here, '..');
const repoRoot = resolve(workerDir, '..');
const clearOnly = process.argv.includes('--clear');

const tmp = mkdtempSync(join(tmpdir(), 'bot-tan-status-seed-'));
const bundled = join(tmp, 'lib.mjs');
await build({
  stdin: {
    contents: `export * from './src/aggregate'; export * from './src/recorder'; export * from './src/tiles';`,
    resolveDir: workerDir,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundled,
  logLevel: 'error',
});
const lib = await import(pathToFileURL(bundled).href);

const sql = ['DELETE FROM samples;', 'DELETE FROM daily;', 'DELETE FROM hourly;', 'DELETE FROM incidents;', 'DELETE FROM meta;'];

if (!clearOnly) {
  const nowMinute = lib.unixMinute(Date.now());
  const totalMinutes = 90 * 1440;
  // 記録開始は75日前ということにする（それより前は「記録なし」）。
  const startMinute = nowMinute - 75 * 1440;
  const firstMinute = nowMinute - totalMinutes + 1;

  // 決まった乱数（毎回同じ見た目になる）
  let seed = 20261221;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  /** [開始（今から何分前）, 長さ（分）, 何をするか] */
  const events = [];
  const add = (agoDays, atMinuteOfDay, length, apply) =>
    events.push({ from: nowMinute - agoDays * 1440 + atMinuteOfDay - (nowMinute % 1440), length, apply });
  add(3, 200, 35, (p) => (p['ollama-api'] = 'down'));
  add(6, 840, 15, () => 'unreachable');
  add(9, 600, 36, (p) => (p['jetstream-events'] = 'stale'));
  add(12, 300, 12, (p) => (p['nagi-appview-api'] = 'down'));
  add(20, 1000, 45, () => 'unreachable');
  add(28, 100, 20, (p) => (p['nagi-appview-indexer'] = 'stale'));
  add(33, 700, 25, (p) => (p['upstream-websocket'] = 'down'));
  add(40, 500, 90, (p) => (p['disk'] = 'stale'));
  add(47, 1300, 8, (p) => (p['bsky-bot'] = 'down'));
  add(55, 400, 30, (p) => (p['ollama-placement'] = 'stale'));
  add(61, 900, 14, (p) => (p['search-gateway'] = 'down'));
  add(1, 1290, 3, (p) => (p['nagi-appview-api'] = 'stale'));
  // Nagi Frontend（外形監視）: OG が数時間止まる（タイルは「ちょっと不調」まで）、クライアント配信が少し止まる。
  add(4, 480, 180, (p) => (p['nagi-og'] = 'down'));
  add(8, 1100, 12, (p) => (p['nagi-client'] = 'down'));
  // 検索の無料枠切れ（stale、停止ではない）を数日
  for (const day of [2, 5, 15, 26, 38]) add(day, 1200, 120, (p) => (p['search-budget'] = 'stale'));
  // ランダムな1分だけの揺れ（障害にはならない）
  for (let i = 0; i < 40; i += 1) {
    const live = lib.PARTS.filter((p) => p.status === 'live');
    const id = live[Math.floor(rand() * live.length)].id;
    events.push({ from: startMinute + Math.floor(rand() * (nowMinute - startMinute)), length: 1, apply: (p) => (p[id] = 'stale') });
  }

  const daily = new Map();
  const hourly = new Map();
  let runs = {};
  const incidents = new Map();
  const recentSamples = [];

  for (let minute = firstMinute; minute <= nowMinute; minute += 1) {
    if (minute < startMinute) continue;
    const parts = Object.fromEntries(
      lib.PARTS.filter((p) => p.status === 'live').map((p) => [p.id, 'ok']),
    );
    let fetched = true;
    for (const event of events) {
      if (minute >= event.from && minute < event.from + event.length) {
        if (event.apply(parts) === 'unreachable') fetched = false;
      }
    }
    // /health が取れない分も、外形監視（probe）の部品は Worker が自分で確認できている。
    const probeParts = Object.fromEntries(
      lib.PARTS.filter((p) => p.source === 'probe').map((p) => [p.id, parts[p.id]]),
    );
    const sample = { minute, fetched, parts: fetched ? parts : probeParts, diskPercent: fetched ? 37.5 : null };
    const day = lib.jstDayKey(minute);
    const hour = lib.unixHour(minute);
    const plan = lib.planMinute({
      sample,
      daily: daily.get(day) ?? lib.emptyBucket(),
      hourly: hourly.get(hour) ?? lib.emptyBucket(),
      runs,
    });
    daily.set(day, plan.daily);
    if (hour >= lib.unixHour(nowMinute) - 30 * 24) hourly.set(hour, plan.hourly);
    runs = plan.runs;
    for (const action of plan.actions) {
      const key = `${action.subject}:${action.started}`;
      if (action.type === 'close') incidents.get(key).ended = action.ended;
      else incidents.set(key, { ...incidents.get(key), ...action, ended: incidents.get(key)?.ended ?? null });
    }
    if (minute > nowMinute - 120) recentSamples.push(sample);
  }

  const q = (value) => (value === null || value === undefined ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);
  for (const sample of recentSamples) {
    const [minute, fetched, parts, disk] = lib.sampleRow(sample);
    sql.push(`INSERT INTO samples VALUES (${minute}, ${fetched}, ${q(parts)}, ${disk ?? 'NULL'});`);
  }
  for (const [day, counts] of daily) sql.push(`INSERT INTO daily VALUES (${day}, ${q(JSON.stringify(counts))});`);
  for (const [hour, counts] of hourly) sql.push(`INSERT INTO hourly VALUES (${hour}, ${q(JSON.stringify(counts))});`);
  for (const i of incidents.values()) {
    sql.push(
      `INSERT INTO incidents VALUES (${q(i.subject)}, ${i.started}, ${i.ended ?? 'NULL'}, ${q(i.kind)}, ${q(i.parts.join(','))});`,
    );
  }
  sql.push(`INSERT INTO meta VALUES ('runs', ${q(JSON.stringify(runs))});`);
  console.log(`seed: daily ${daily.size}, hourly ${hourly.size}, incidents ${incidents.size}, samples ${recentSamples.length}`);
}

const file = join(tmp, 'seed.sql');
writeFileSync(file, sql.join('\n'));
execFileSync(
  'npx',
  ['wrangler', 'd1', 'execute', 'bot-tan-status', '--local', '-c', join(workerDir, 'wrangler.jsonc'), '--file', file, '--yes'],
  { cwd: repoRoot, stdio: 'inherit' },
);
console.log(clearOnly ? 'ローカルの履歴を空にしました。' : 'ローカルに作り物の履歴を入れました（開発専用）。');
