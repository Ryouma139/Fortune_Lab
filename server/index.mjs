// FORTUNE LAB API の Node の入口（npm start）。Cloudflare に置くときは server/worker.mjs を使う。
// 本番の dist/ の静的ファイルも配る（npm run build の後に npm start）。
//
// 環境変数（.env。.env.example を参照）
//   DATABASE_URL      Neon の接続文字列
//   PORT              待ち受けるポート（省略時 8787）
//   TRUST_PROXY       前段のプロキシ（cloudflare / xff）。server/rateLimit.mjs を参照
//   RATE_LIMIT_SCALE  回数制限の倍率（省略時 1）

import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRequest, stats } from './app.mjs';
import { send } from './http.mjs';
import { startNodePool } from './db.mjs';

startNodePool();

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 8787);
const DIST = join(ROOT, 'dist', 'client'); // vite build（Cloudflare のプラグイン）は画面のファイルを dist/client に出す

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(res, path) {
  const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
  if (!file.startsWith(DIST)) return send(res, 403, { error: 'forbidden' });
  try {
    if (!statSync(file).isFile()) throw new Error();
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

const server = createServer(async (req, res) => {
  if (await handleRequest(req, res)) return;
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
  let p;
  try { p = decodeURIComponent(path); } catch { return send(res, 400, { error: 'bad path' }); }
  serveStatic(res, p);
});

// ゆっくり送り続けて接続を占有する攻撃（Slowloris）への対策（Cloudflare では Cloudflare が受け持つ）
server.headersTimeout = 10_000;    // ヘッダーを受け取り終わるまで（初期値 60秒）
server.requestTimeout = 15_000;    // 本文まで受け取り終わるまで（初期値 300秒）
server.maxRequestsPerSocket = 100; // 1つの接続で受ける要求の数（初期値 無制限）

setInterval(() => {
  if (stats.rejected) console.warn(`[rate-limit] 直近1分で ${stats.rejected} 件を断りました`);
  stats.rejected = 0;
}, 60_000).unref();

server.listen(PORT, () => console.log(`FORTUNE LAB API: http://localhost:${PORT}`));
