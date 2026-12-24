# bot-tan.com

全肯定botたん（Zenkoutei Bot-tan）の公式ポータルサイト。

Bluesky bot 本体は [suibari/bsky-affirmative-bot](https://github.com/suibari/bsky-affirmative-bot) にあります。
このリポジトリは紹介サイトのみで、bot のロジックは含みません。

## 構成

- **Astro 7**（`output: static`）+ **Tailwind CSS v4**
- トップは1ページ縦スクロール構成。`/` が日本語、`/en/` が英語、`/sv/` がスウェーデン語
- ステータスは別ページ（`/status/`、`/en/status/`、`/sv/status/`）
- ホスティング: **Cloudflare Pages**

```
src/
├── i18n/                   # 全コピーをここに集約（ja.ts / en.ts は Dictionary 型で同期を強制）
├── lib/
│   ├── sketch.ts           # 手描き風 SVG パスをビルド時に生成
│   └── botStatus.ts        # bot ステータスの WebSocket / API クライアント
├── components/
│   ├── SkyBackdrop.astro   # スクロールで移り変わる空
│   ├── Doodles.astro       # 背景に漂う手描きの蝶と雲
│   ├── SketchFrame.astro   # 手描き枠線
│   ├── sections/           # 各セクション
│   ├── dashboard/          # リアルタイムダッシュボード
│   └── status/             # ステータスページ
└── pages/
    ├── index.astro         # ja
    ├── en/index.astro      # en
    └── status/index.astro  # ステータス（en/ と sv/ にもある）
worker/                     # ステータス履歴を記録する Cloudflare Worker
```

## 開発

```sh
npm install
npm run dev        # http://localhost:4321
npm run build
npm run preview
npm run check      # 型チェック（en.ts の翻訳漏れもここで落ちる）
```

コピーを直すときは `src/i18n/ja.ts` と `src/i18n/en.ts` の両方を編集してください。
`Dictionary` 型（`src/i18n/types.ts`）でキーの過不足を検出します。

ブランドロゴ・OGP・favicon を作り直す場合（生成物はコミットします）:

```sh
node scripts/generate-logo.mjs  # bot-tan.com ロゴ。要 Mochiy Pop One
node scripts/generate-ogp.mjs   # OGP / favicon / タッチアイコン。要 Yomogi
```

どちらもフォントをシステムにインストールしてから実行してください（Google Fonts）。

## ダッシュボードの接続先

bot の biorhythm server から WebSocket でリアルタイムに受け取ります。
既定値がコードに入っているので `.env` なしでも動きます（`.env.example` 参照）。

| 変数 | 既定値 |
| :--- | :--- |
| `PUBLIC_BOT_WS_URL` | `wss://bot-tan.suibari.com/ws`（dev では `ws://localhost:3000/ws`） |
| `PUBLIC_FOLLOWER_API_URL` | フォロワー履歴を返す Cloudflare Worker |
| `PUBLIC_HEALTH_HISTORY_API_URL` | ステータス履歴を返す Cloudflare Worker（`worker/`） |

おすすめ投稿は `https://public.api.bsky.app` の公開 XRPC を直接叩いています（`@atproto/api` は入れていません）。

`biorhythm_server` は WebSocket の Origin を許可リストで検査します。**新しいドメインから
繋ぐときは、bot リポジトリ側の許可リストに追加が必要**です（`https://bot-tan.com` は対応済み）。
許可外のオリジンはハンドシェイク時に 403 で拒否されます。

## ステータス履歴 Worker（`worker/`）

毎分 `https://bot-tan.suibari.com/health` を外から取得し、Nagi Frontend の URL を外から確認して D1 に記録し、`GET /history` で返します。
保存するのは状態と時刻、ディスク使用率だけです（`lastError` / `message` は保存しません）。

- 部品とタイルの対応、割合の数え方: `worker/src/tiles.ts`（サイト側も同じファイルを読む）
- サイトでの見せ方（どのタイルを独立して出すか、上部の要約の判定）: `src/lib/statusTiles.ts`。
  検索（`search`）は記録・集計では1タイルのままで、表示だけ Nagi LLM の「くわしく」に入れている
- 色のしきい値、障害判定: `worker/src/aggregate.ts`
- 保持期間: 生データ90日、時間別30日、日別は無期限（日付境界は JST）
- 部品を増やすとき: `PARTS` に ID を足す（`src/i18n` の `parts` に名前が無いと型チェックで落ちる）。
  bot-tan-core の `/health` にまだ出ていない部品は `status` を `proposed` にしておき（未監視の扱い）、
  出るようになったら `live` に変える。いまは `proposed` の部品は無い（`fedi-bot` / `misskey-stream` も `live`）
- 表示順は `STATUS_TILES` と `PARTS` の並び。記録（D1）は部品 ID・タイル ID をキーにしているので、
  並びを変えても過去の記録や集計は変わらない
- Nagi LLM（`llm`）のカードには、Ollama の2部品に続けて botたん3つを
  Bluesky botたん（`bsky-bot`）→ Nagi botたん（`nagi-bot`）→ Fediverse botたん（`fedi-bot`）の順に並べている。
  3つとも自前のプロセスで Pi で動くので、同じ数え方（取得不可は停止に数える）で Nagi LLM の調子・割合に入る
- Fediverse botたんが接続する Misskey サーバーとの接続（`misskey-stream`）は、上流として補助の `fediUpstream`
  タイルに分けている。Misskey サーバー側の不調を botたん自身の故障と混同しないためで、表示は Nagi LLM の
  「くわしく」（検索補助の下）に出し、Nagi LLM の色・割合・上部の要約には入れない。
  経路は既存の `/health` だけで、fedi-bot へ直接は取りに行かない（fedi-bot は loopback のみで待ち受けている）
- 以前（bot-tan-com #16）は `fedi-bot` を独立した `fedi` タイルにしていた。`fedi` はいまは記録しないタイル
  （`RETIRED_TILES`）で、D1 に残った `t.fedi` は読まない。`fedi` の障害行が残っていれば名前だけ出し、
  開いたままの区間は次の cron で閉じる。部品 `fedi-bot` の記録は部品 ID のままなので続いている
- Nagi Frontend（`frontend`）は `/health` ではなく、Worker が毎分自分で URL を外から確認する（`worker/src/probes.ts`、
  部品は `source: 'probe'`）。クライアント配信 `nagi-client`（`https://nagi.suibari.com/` が 2xx なら ok）と、
  共有画像 `nagi-og`（`https://nagi-og.suibari.com/healthz` の本文が `ok` なら ok）。失敗したら5秒後に1回だけ再試行し、
  それでも駄目なら down（取得不可ではない）。`/health` が取れない分も記録し、WebSocket のリアルタイム表示には出ないので
  現在の状態は Worker の最新の記録から出す。`nagi-og` は `tileCap: 'stale'` で、止まっても部品の行は「止まってた」、
  タイルと上部の要約は「ちょっと不調」まで。タイルの割合は stale を正常側に数える（`nagi-client` は ok / down しか
  返さないので、タイルの stale は OG 由来だけ）。OG の描画内容の点検はここではしない

### ローカルで動かす

```sh
cp worker/.dev.vars.example worker/.dev.vars
npm run worker:migrate:local
npm run worker:dev                                # http://localhost:8787
curl "http://localhost:8787/__scheduled"          # cron を1回動かす
PUBLIC_HEALTH_HISTORY_API_URL="http://localhost:8787/history" npm run dev
npm run worker:test && npm run worker:typecheck
```

`npm run worker:seed:local` は**開発専用**です。ローカル D1 を消して作り物の履歴を入れます
（`-- --clear` で空にするだけ）。本番の D1 には書けません。

### 初回デプロイ（オーナー作業）

Cron Trigger を1枠使います（無料枠はアカウント全体で5枠）。サイトより先に Worker を出してください。

```sh
npx wrangler d1 create bot-tan-status
# 出てきた database_id を worker/wrangler.jsonc に書いてコミットする
npx wrangler d1 migrations apply bot-tan-status --remote -c worker/wrangler.jsonc
npm run worker:deploy        # 2回目以降は Workers Builds が自動でデプロイする
# 1〜2分待って、latest が入っていることを確かめる
curl https://bot-tan-status-worker.404-not-found-address.workers.dev/history
```

URL が上と違うときは、Cloudflare Pages の環境変数 `PUBLIC_HEALTH_HISTORY_API_URL` に
`https://…/history` を設定して、サイトをビルドし直します。

### 自動デプロイ（Workers Builds）

Worker は GitHub に接続してあり、**`main` へのマージ（push）のときだけ**自動でデプロイされます。
PR のブランチ（本番以外のブランチ）のビルドは無効にしてあるので、PR に Workers Builds のチェックは付きません。
Worker のビルドやデプロイの失敗はマージ後に初めて分かるので、Worker を変えた PR をマージしたら、
ダッシュボード（Workers & Pages → bot-tan-status-worker → Deployments / Builds）でビルドが成功したことと、
`/history` が期待どおりに返ることを確かめてください。PR の段階では `npm run worker:test` /
`npm run worker:typecheck` と `npm run worker:deploy -- --dry-run`（アップロードせずにビルドだけ確かめる）で確認します。

wrangler の設定はリポジトリ直下ではなく `worker/wrangler.jsonc` にあるので、ダッシュボードの設定
（Settings → Build）は次のとおりです。既定の `npx wrangler deploy` のままだと、直下の Astro サイトを
Worker にしようとして失敗します。

| 項目 | 値 |
|---|---|
| Root directory（ルートディレクトリ） | `/`（空欄。依存は直下の `package.json` から入る） |
| Build command（ビルドコマンド） | 空欄（wrangler が deploy 時にまとめる） |
| Deploy command（デプロイコマンド） | `npx wrangler deploy -c worker/wrangler.jsonc` |
| Builds for non-production branches（本番以外のブランチのビルド） | 無効 |
| Production branch（本番ブランチ） | `main` |

D1 のマイグレーションは自動では流れません。`worker/migrations/` を足したときは、マージ前に
`npx wrangler d1 migrations apply bot-tan-status --remote -c worker/wrangler.jsonc` を手で流してください。

## デプロイ（Cloudflare Pages）

| 項目 | 値 |
| :--- | :--- |
| Build command | `npm run build` |
| Output directory | `dist` |
| Node version | 22 以上 |

### ⚠️ ハンドル検証について

`bot-tan.com` は **botたん自身の Bluesky ハンドル**です。
`public/.well-known/atproto-did` に botたんの DID を置いてあり、`public/_headers` で
`text/plain` として配信しています。**このファイルを消すとハンドル検証が壊れる可能性があります。**

DNS TXT (`_atproto.bot-tan.com`) 方式で検証されている場合は不要ですが、
残しておいても害はないため保険として配置しています。
