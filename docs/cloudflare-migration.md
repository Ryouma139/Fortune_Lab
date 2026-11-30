# Cloudflare Workers への移行と運用

2026-11-30 時点のまとめ。コミット `7984585`「Cloudflare Workers で公開できるようにする」。

- 公開先：https://fortune-lab.tryoma0227.workers.dev
- リポジトリ：GitHub `Ryouma139/Fortune_Lab`（`main`）

---

## 1. 変えたこと

### 全体の形

```
ブラウザ ─┬─ 画面のファイル（index.html・admin.html・assets/） → Cloudflare が直接配る
          └─ /api/*  → Worker（server/worker.mjs） → Hyperdrive → Neon（PostgreSQL）
```

### ファイルごと

| ファイル | 内容 |
|---|---|
| `server/app.mjs`（新規） | API の本体。もとは `server/index.mjs` にあった処理を移した。Workers と Node の両方から使う |
| `server/worker.mjs`（新規） | Cloudflare Workers の入口。Node の http に似た req / res を作って `app.mjs` に渡す。本文の上限は 600KB |
| `server/index.mjs` | Node で動かすとき（`npm start`）の入口だけになった |
| `server/db.mjs` | Workers ではリクエストごとに1本の接続を開いて閉じる（`runWithDb`）。Node では接続プール（`startNodePool`）。どちらも `pool.query(...)` で同じように使える |
| `server/rateLimit.mjs` | 回数制限を2種類に分けた。1分単位のものは Worker のメモリ、ログイン・新しい匿名 ID など期間の長いものは DB の `rate_limits` で数える（Cloudflare は拠点ごとに別々に動くため） |
| `server/schema.sql` | `rate_limits` テーブルを追加 |
| `wrangler.jsonc`（新規） | Workers の設定。`/api/*` だけ Worker が受ける、Hyperdrive の紐付け、変数 `NODE_ENV` と `TRUST_PROXY` |
| `vite.config.ts` | `@cloudflare/vite-plugin` を使い、`npm run dev` で画面と API を一緒に動かす。手元では `.env` の `DATABASE_URL` から `-pooler` を外したアドレスでつなぐ |
| `package.json` | Vite 5 → 7、`wrangler` を追加。`dev:api` を削除し、`deploy` を追加。`preview` はビルドしてから試す形に |
| `.gitignore` | `.wrangler` と `.dev.vars` を追加 |
| `README.md` | コマンドの一覧と「公開（Cloudflare Workers）」の節を追加。管理者のパスワードは20文字以上 |
| `src/pages/*` など | 画面の文言の整理（about・ad-policy・privacy など）も同じコミットに含む |

### 移行中に直したこと

- `src/features/growthPage.ts` が途中で切れた状態になっていて型チェックが通らなかったので、直前のコミットの状態に戻した。

---

## 2. 実行したこと

1. `npm run build`：型チェックとビルドが通ることを確認
2. `npm run db:migrate`：Neon に `rate_limits` テーブルを作成（既存のデータには影響なし）
3. `npm run deploy`：Cloudflare に公開。`/`・`/admin`・`/api/state`・`/api/articles`・`/api/announcements` がすべて 200 を返し、DB にもつながることを確認
4. コミットして GitHub に push
5. Cloudflare のダッシュボードで GitHub と連携（Workers Builds）。`.env` のない状態でもビルドが通ることを確認済み

---

## 3. 環境変数とシークレット

Cloudflare に置いているもの（`wrangler.jsonc` に書いてあり、公開のたびにこの内容になる。ダッシュボードで直しても次の公開で戻るので、変えるときは `wrangler.jsonc` を直す）：

| 名前 | 値 | 役割 |
|---|---|---|
| `NODE_ENV` | `production` | ログインの Cookie を HTTPS のときだけ送る |
| `TRUST_PROXY` | `cloudflare` | 回数制限に使う IP を `CF-Connecting-IP` から読む |
| `HYPERDRIVE`（バインディング） | `fortune-lab-db` | Neon への接続 |

手元の `.env` だけで使うもの（Cloudflare には要らない）：

| 名前 | 使う場面 |
|---|---|
| `DATABASE_URL` | `npm run dev`・`npm run db:migrate`・`npm run admin:password`。Workers では Hyperdrive が接続先を持っている |
| `ADMIN_PASSWORD_HASH` | DB にパスワードが無いときだけ使う予備。ふだんは `npm run admin:password` で DB に入れる |

必要なときだけ使うもの：`RATE_LIMIT_SCALE`（攻撃を受けているときに `0.5` などにして回数制限を厳しくする）。

---

## 4. 公開の流れ

- **ふだん：** コミットして `main` に push すると、Cloudflare が自動でビルドして公開する（ビルド：`npm run build`、公開：`npx wrangler deploy`）。
- **手で公開したいとき：** `npm run deploy`。
- 公開できたかの確認：ダッシュボードの「デプロイ」タブ、または `npx wrangler deployments list`。

※ GitHub と連携したあとの push はまだしていないので、push で自動公開されるところは未確認。次の push で確かめる。

---

## 5. DB の更新

### データ（種の記録・記事・閲覧数など）

操作したその場で本番の DB に書き込まれる。公開し直す必要はない。

### テーブルの形（マイグレーション）

自動では変わらない。手元で `npm run db:migrate` を流したときだけ変わる。push や公開では DB は変わらない。

動く順番：

```
npm run db:migrate
  └ package.json：node --env-file-if-exists=.env server/migrate.mjs
      └ server/migrate.mjs
          1. startNodePool()（server/db.mjs）… .env の DATABASE_URL で Neon につなぐ
          2. server/schema.sql を丸ごと読む
          3. pool.query(sql) で1回で流す
          4. 接続を閉じる
```

テーブルや列を足すときの手順：

1. `server/schema.sql` に、`CREATE TABLE IF NOT EXISTS` や `ADD COLUMN IF NOT EXISTS` の形で書く
2. **先に** `npm run db:migrate` を流す
3. **そのあとで** push する（自動で公開される）

逆の順番だと、新しいコードがまだないテーブルを読みに行き、エラー（503）になる。

決まりごと：

- `schema.sql` は毎回全体を流し直す作り。どこまで流したかの記録はない
- 列を消す・型を変える・名前を変えるといった変更は `schema.sql` に書かず、その場で一度だけ SQL を流す
- こうした変更が増えてきたら、番号付きのマイグレーション（済んだものを表に記録する形）に移すことを考える

---

## 6. 気をつけること

- **手元と本番が同じ DB を使っている。** `.env` の `DATABASE_URL` と Hyperdrive は、同じ Neon の DB（`ep-plain-forest-…` の `neondb`）を指している。手元の `npm run dev` で試した書き込みも、`npm run db:migrate` も、そのまま本番に効く。分けたいときは、Neon のブランチで開発用の DB を作り、`.env` だけをそちらに向ける。
- ビルドのときに「Using secrets defined in .env」と出るのは、手元で試すための設定ファイル（`dist/fortune_lab/.dev.vars`）に `.env` の値をコピーしているだけ。Cloudflare には送られない。
- `npx wrangler whoami` で「`billing:write` の権限が足りない」と警告が出るが、課金まわりの権限なので公開には影響しない。
