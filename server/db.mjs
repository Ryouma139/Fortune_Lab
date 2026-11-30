// DB（Neon / PostgreSQL）への接続。どのファイルも `pool.query(...)` / `pool.connect()` で使う。
//
// - Cloudflare Workers：リクエストごとに1本の接続を開く（Workers では接続をリクエストをまたいで使い回せない）。
//   接続先は Hyperdrive（server/worker.mjs が runWithDb で渡す）。Hyperdrive が接続をまとめるので、毎回開いても速い。
// - Node（npm start・スクリプト）：startNodePool() で接続プールを作る。接続先は環境変数 DATABASE_URL。

import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

const requestDb = new AsyncLocalStorage();
let nodePool = null;

/** Node 用の接続プールを作る（npm start・npm run db:migrate など） */
export function startNodePool() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL が設定されていません。.env.example を .env にコピーして、Neon の接続文字列を書いてください。');
    process.exit(1);
  }
  nodePool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX ?? 10),
    // Neon は使われていない間に計算資源を止める（scale to zero）。起き上がりを待てるよう長めに取る
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    // 1つの問い合わせを待つ上限（Neon の接続プール経由では statement_timeout が効かないため、ドライバ側で区切る）
    query_timeout: 5_000,
  });
  // 接続が切れても（Neon の一時停止など）プロセスを落とさない
  nodePool.on('error', (e) => console.error('[db]', e.message));
  return nodePool;
}

/**
 * Workers：このリクエストの間だけ使う接続を用意して fn を動かす。接続は最初に使うときに開き、最後に閉じる。
 * @param {string} connectionString Hyperdrive の接続文字列
 * @param {() => Promise<T>} fn
 * @param {(p: Promise<unknown>) => void} [waitUntil] 応答を返した後に接続を閉じるため
 * @template T
 */
export async function runWithDb(connectionString, fn, waitUntil) {
  const state = { client: null, connecting: null };
  try {
    return await requestDb.run({ connectionString, state }, fn);
  } finally {
    if (state.client) {
      const closing = state.client.end().catch(() => undefined);
      if (waitUntil) waitUntil(closing);
      else await closing;
    }
  }
}

async function requestClient(store) {
  const { state } = store;
  if (state.client) return state.client;
  state.connecting ??= (async () => {
    const client = new pg.Client({ connectionString: store.connectionString, query_timeout: 5_000 });
    await client.connect();
    state.client = client;
    return client;
  })();
  return state.connecting;
}

/** どのファイルからも同じ形で使う（Node の pg.Pool と同じ query / connect） */
export const pool = {
  async query(...args) {
    const store = requestDb.getStore();
    if (store) return (await requestClient(store)).query(...args);
    if (!nodePool) throw new Error('DB に接続していません（startNodePool か runWithDb の中で使ってください）');
    return nodePool.query(...args);
  },
  /** トランザクション用。Workers ではこのリクエストの接続をそのまま使う（release しても閉じない） */
  async connect() {
    const store = requestDb.getStore();
    if (store) {
      const client = await requestClient(store);
      return { query: (...args) => client.query(...args), release() {} };
    }
    if (!nodePool) throw new Error('DB に接続していません');
    return nodePool.connect();
  },
  async end() {
    if (nodePool) await nodePool.end();
  },
};
