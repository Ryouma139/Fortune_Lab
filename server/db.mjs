// Neon（PostgreSQL）への接続。接続文字列は環境変数 DATABASE_URL。
// Neon のダッシュボードで「Pooled connection」の文字列を使う（ホスト名に -pooler が付くもの）。

import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL が設定されていません。.env.example を .env にコピーして、Neon の接続文字列を書いてください。');
  process.exit(1);
}

export const pool = new pg.Pool({
  connectionString: url,
  max: Number(process.env.PG_POOL_MAX ?? 10),
  // Neon は使われていない間に計算資源を止める（scale to zero）。起き上がりを待てるよう長めに取る
  connectionTimeoutMillis: 15_000,
  idleTimeoutMillis: 30_000,
  // 1つの問い合わせを待つ上限。Neon の接続プール経由では statement_timeout（DB 側の上限）が
  // 接続時の設定として効かないので、ドライバ側で区切る。DB 側の上限は、公開前にアプリ専用の
  // ロールを作って ALTER ROLE ... SET statement_timeout = '5s' で設定する
  query_timeout: 5_000,
});

// 接続が切れても（Neon の一時停止など）プロセスを落とさない
pool.on('error', (e) => console.error('[db]', e.message));
