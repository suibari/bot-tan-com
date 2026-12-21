-- ステータス履歴（issue #9）。D1 の書き込み枠（アカウント共有 10万行/日）を圧迫しないよう、
-- 1分あたりの書き込みは samples 1行 + daily 1行 + hourly 1行 + meta 0〜1行 に抑える。
-- 記録するのは状態と時刻だけ。lastError / message / 部品名は保存しない。

-- 生データ。1分1行（案B）。parts は {"部品ID":"ok|stale|down|unknown|unconfigured"} の JSON。
-- fetched=0 は取得不可（Worker が /health に届かなかった）。保持は90日（cron が毎日消す）。
CREATE TABLE samples (
  minute INTEGER PRIMARY KEY,           -- Unix 分（epoch ms / 60000）
  fetched INTEGER NOT NULL,             -- 1: 取得できた, 0: 取得不可
  parts TEXT,                           -- 取得不可のときは NULL
  disk_pct REAL                         -- storage のディスク使用率（%）。保存してよい数値はこれだけ
);

-- 日別集計（JST の日付境界）。無期限に残す。counts は
-- {"t":{タイルID:[ok,stale,down,取得不可,不明]},"p":{部品ID:[...]}} の JSON（単位は分）。
CREATE TABLE daily (
  day INTEGER PRIMARY KEY,              -- YYYYMMDD（JST）
  counts TEXT NOT NULL
);

-- 時間別集計（直近24時間の帯用）。保持は30日。
CREATE TABLE hourly (
  hour INTEGER PRIMARY KEY,             -- Unix 時（epoch ms / 3600000）
  counts TEXT NOT NULL
);

-- 障害（down / stale / 取得不可が2分以上継続）。subject はタイル ID か 'fetch'（取得不可）。
CREATE TABLE incidents (
  subject TEXT NOT NULL,
  started INTEGER NOT NULL,             -- Unix 分
  ended INTEGER,                        -- 復旧した最初の分。NULL は継続中
  kind TEXT NOT NULL,                   -- down | stale | unreachable（区間中で一番悪いもの）
  parts TEXT,                           -- 悪くなっていた部品 ID（カンマ区切り）
  PRIMARY KEY (subject, started)
);
CREATE INDEX incidents_started ON incidents (started DESC);

-- 障害判定の途中状態など。key='runs' に続いている区間を JSON で持つ。
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
