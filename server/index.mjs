// FORTUNE LAB API サーバー（DB は Neon / PostgreSQL）
//
// 端末の localStorage に保存しているもの（種の記録・生まれ月）を、匿名 ID ごとに DB にも保存する。
// 端末には httpOnly Cookie の合言葉だけを渡し、DB には合言葉のハッシュだけを置く。
// 匿名 ID（users の行）は、最初に書き込んだときに作る。見るだけの人・ボットの分は DB に残さない。
//
//   GET    /api/state           今の状態（Cookie がなければ合言葉を発行。期限も毎回延ばす）
//   PUT    /api/birth-month     { month: 1..12 | null }
//   PUT    /api/seeds/:id       種を1件、丸ごと保存（追加・更新とも）
//   PUT    /api/seeds           { seeds: Seed[] } をまとめて保存（初回の移行用）
//   DELETE /api/seeds/:id       種を1件削除
//   DELETE /api/seeds           種を全件削除
//   GET    /api/articles        公開中の記事（記事は管理画面 /admin.html から書く。server/admin.mjs）
//   GET    /api/announcements   今出しているお知らせの帯（管理画面から書く）
//   POST   /api/events          利用状況の集計に1回足す { event, key, source }（server/events.mjs）
//   GET    /api/together?month=YYYY-MM 「見る」：その月、星座ごとに何人が悩みの種を残したか（server/together.mjs）
//
// 回数を超えたら 429、DB に届かなければ 503。ブラウザ側はどちらも送信待ちに残して後で送り直す。
//
// 環境変数（.env。.env.example を参照）
//   DATABASE_URL      Neon の接続文字列
//   PORT              待ち受けるポート（省略時 8787）
//   TRUST_PROXY       前段のプロキシ（cloudflare / xff）。server/rateLimit.mjs を参照
//   RATE_LIMIT_SCALE  回数制限の倍率（省略時 1）
//   ADMIN_PASSWORD_HASH  管理者のパスワードのハッシュ（npm run admin:password で作る。無ければ管理画面は使えない）
//
// 本番では dist/ の静的ファイルも配信する（npm run build の後に npm start）。

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.mjs';
import { handleAdmin } from './admin.mjs';
import { listPublic } from './articles.mjs';
import { listActive } from './announcements.mjs';
import { isValidEvent, recordEvent } from './events.mjs';
import { together } from './together.mjs';
import { HttpError, STAR_IDS, isJsonRequest, parseCookies, readJson, send, tooMany } from './http.mjs';
import { clientIp, take } from './rateLimit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 8787);
const DIST = join(ROOT, 'dist');
const IS_PROD = process.env.NODE_ENV === 'production';

const COOKIE = 'fl_device';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 400; // ブラウザが許す上限（約400日）
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;     // randomBytes(32) の base64url
const MAX_SEEDS = 300;

/** 要求ごとの本文の上限 */
const BODY_LIMIT = {
  seed: 8 * 1024,    // 種1件（実際は 1KB 未満）
  birth: 1024,
  bulk: 512 * 1024,  // 種300件
};

/* ---------- DB ---------- */

const SQL = {
  // 合言葉から利用者を引き、最後に使った日時を更新する
  touchDevice: `
    WITH d AS (
      UPDATE user_devices SET last_seen_at = now() WHERE token_hash = $1 RETURNING user_id
    )
    UPDATE users SET last_seen_at = now() FROM d WHERE users.id = d.user_id RETURNING users.id`,
  insertUser: 'INSERT INTO users DEFAULT VALUES RETURNING id',
  // 同じ合言葉で同時に書き込みが来たときは、先に入った方を使う
  insertDevice: 'INSERT INTO user_devices (token_hash, user_id) VALUES ($1, $2) ON CONFLICT (token_hash) DO NOTHING RETURNING user_id',
  getBirth: 'SELECT birth_month FROM users WHERE id = $1',
  setBirth: 'UPDATE users SET birth_month = $1, updated_at = now() WHERE id = $2',
  listSeeds: `SELECT * FROM seeds WHERE user_id = $1 ORDER BY recorded_at DESC LIMIT ${MAX_SEEDS}`,
  // 他人の種と同じ ID なら更新しない（WHERE で弾き、返る行が0件になる）
  upsertSeed: `
    INSERT INTO seeds (id, user_id, recorded_at, star, tags, matched, shown, read, experiment_done)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (id) DO UPDATE SET
      recorded_at = excluded.recorded_at, star = excluded.star, tags = excluded.tags,
      matched = excluded.matched, shown = excluded.shown, read = excluded.read,
      experiment_done = excluded.experiment_done, updated_at = now()
    WHERE seeds.user_id = excluded.user_id
    RETURNING id`,
  trimSeeds: `
    DELETE FROM seeds WHERE user_id = $1 AND id NOT IN (
      SELECT id FROM seeds WHERE user_id = $1 ORDER BY recorded_at DESC LIMIT ${MAX_SEEDS})`,
  deleteSeed: 'DELETE FROM seeds WHERE id = $1 AND user_id = $2',
  clearSeeds: 'DELETE FROM seeds WHERE user_id = $1',
};

const hashToken = (token) => createHash('sha256').update(token).digest();

/** 合言葉に対応する利用者。まだいなければ null（DB には書かない） */
async function findUser(tokenHash) {
  const { rows } = await pool.query(SQL.touchDevice, [tokenHash]);
  return rows[0]?.id ?? null;
}

/** 合言葉に対応する利用者を作る。同時に作られていたらそちらを返す */
async function createUser(tokenHash) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const userId = (await client.query(SQL.insertUser)).rows[0].id;
    const { rows } = await client.query(SQL.insertDevice, [tokenHash, userId]);
    if (rows[0]) {
      await client.query('COMMIT');
      return userId;
    }
    await client.query('ROLLBACK'); // 先に作られていた。作りかけの users の行は取り消す
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return findUser(tokenHash);
}

const seedParams = (userId, s) =>
  [s.id, userId, s.at, s.star, s.tags, s.matched, s.shown, s.read, s.experimentDone];

function rowToSeed(r) {
  return {
    id: r.id, at: new Date(r.recorded_at).toISOString(), star: r.star,
    tags: r.tags, matched: r.matched, shown: r.shown, read: r.read,
    experimentDone: r.experiment_done,
  };
}

/** 種をまとめて保存。他人の ID と重なるものが1つでもあれば全部取り消して false */
async function saveSeeds(userId, seeds) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const s of seeds) {
      const { rowCount } = await client.query(SQL.upsertSeed, seedParams(userId, s));
      if (rowCount === 0) {
        await client.query('ROLLBACK');
        return false;
      }
    }
    await client.query(SQL.trimSeeds, [userId]);
    await client.query('COMMIT');
    return true;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/* ---------- 入力チェック（src/lib/seedStore.ts の isSeed と同じ形） ---------- */

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;
const isStrArray = (v, max) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= 100);

function isSeed(v) {
  return typeof v === 'object' && v !== null &&
    typeof v.id === 'string' && UUIDISH.test(v.id) &&
    typeof v.at === 'string' && !Number.isNaN(Date.parse(v.at)) &&
    typeof v.star === 'string' && STAR_IDS.has(v.star) &&
    isStrArray(v.tags, 20) && isStrArray(v.matched, 50) && isStrArray(v.shown, 20) && isStrArray(v.read, 50) &&
    typeof v.experimentDone === 'boolean';
}

const isMonthOrNull = (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 12);

/* ---------- HTTP ---------- */

function setTokenCookie(res, token) {
  res.setHeader('Set-Cookie', [
    `${COOKIE}=${token}`, 'Path=/api', 'HttpOnly', 'SameSite=Lax', `Max-Age=${COOKIE_MAX_AGE}`,
    ...(IS_PROD ? ['Secure'] : []),
  ].join('; '));
}

/** 要求の種類。回数制限の区分と本文の上限を決める。当てはまらなければ null */
function routeOf(method, path) {
  if (method === 'GET' && path === '/api/state') return { name: 'state', limit: 'state' };
  if (method === 'PUT' && path === '/api/birth-month') return { name: 'birth', limit: 'write', body: BODY_LIMIT.birth };
  if (method === 'PUT' && path === '/api/seeds') return { name: 'bulk', limit: 'bulk', body: BODY_LIMIT.bulk };
  if (method === 'DELETE' && path === '/api/seeds') return { name: 'clear', limit: 'write' };
  const m = path.match(/^\/api\/seeds\/([^/]+)$/);
  if (m) {
    let id;
    try { id = decodeURIComponent(m[1]); } catch { return null; }
    if (method === 'PUT') return { name: 'seed', limit: 'write', body: BODY_LIMIT.seed, id };
    if (method === 'DELETE') return { name: 'delete', limit: 'write', id };
  }
  return null;
}

let rejected = 0; // 回数制限で断った数（1分ごとにログへ）

async function handleApi(req, res, path) {
  const route = routeOf(req.method, path);
  if (!route) return send(res, 404, { error: 'not found' });

  // 別サイトからのフォーム送信などを弾く（同一オリジンの fetch は JSON で来る）
  if (req.method !== 'GET' && !isJsonRequest(req)) {
    return send(res, 415, { error: 'json only' });
  }

  const ip = clientIp(req);
  const wait = take(route.limit, ip);
  if (wait) {
    rejected++;
    return tooMany(res, wait);
  }

  const body = route.body ? await readJson(req, route.body) : null;

  // 合言葉。無い・形が違うときは新しく作る。状態取得のたびに期限を延ばす
  let token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token || !TOKEN_RE.test(token)) {
    token = randomBytes(32).toString('base64url');
    setTokenCookie(res, token);
  } else if (route.name === 'state') {
    setTokenCookie(res, token);
  }
  const tokenHash = hashToken(token);

  if (route.name === 'state') {
    const userId = await findUser(tokenHash);
    if (!userId) return send(res, 200, { birthMonth: null, seeds: [] });
    const [birth, seeds] = await Promise.all([
      pool.query(SQL.getBirth, [userId]),
      pool.query(SQL.listSeeds, [userId]),
    ]);
    return send(res, 200, { birthMonth: birth.rows[0]?.birth_month ?? null, seeds: seeds.rows.map(rowToSeed) });
  }

  // 入力を確かめてから利用者を作る（不正な要求で行が増えないように）
  if (route.name === 'birth' && !isMonthOrNull(body?.month)) return send(res, 400, { error: 'bad month' });
  if (route.name === 'seed' && (!isSeed(body) || body.id !== route.id)) return send(res, 400, { error: 'bad seed' });
  if (route.name === 'bulk') {
    const seeds = body?.seeds;
    if (!Array.isArray(seeds) || seeds.length > MAX_SEEDS || !seeds.every(isSeed)) return send(res, 400, { error: 'bad seeds' });
  }

  let userId = await findUser(tokenHash);
  if (!userId) {
    // 消す・未設定に戻すだけなら、利用者を作る必要はない
    if (route.name === 'delete' || route.name === 'clear') return send(res, 204);
    if (route.name === 'birth' && body.month === null) return send(res, 204);
    const w = take('newUser', ip);
    if (w) {
      rejected++;
      return tooMany(res, w);
    }
    userId = await createUser(tokenHash);
  }

  switch (route.name) {
    case 'birth':
      await pool.query(SQL.setBirth, [body.month, userId]);
      return send(res, 204);
    case 'seed':
      return (await saveSeeds(userId, [body])) ? send(res, 204) : send(res, 409, { error: 'id taken' });
    case 'bulk':
      return (await saveSeeds(userId, body.seeds)) ? send(res, 204) : send(res, 409, { error: 'id taken' });
    case 'delete':
      await pool.query(SQL.deleteSeed, [route.id, userId]);
      return send(res, 204);
    case 'clear':
      await pool.query(SQL.clearSeeds, [userId]);
      return send(res, 204);
  }
}

/**
 * 誰が見ても同じ一覧の置き方：ブラウザは毎回取り直し（管理画面で保存したらすぐ見える）、
 * CDN（Cloudflare など）は1分だけ置いてよい（大量のアクセスを DB まで通さない）
 */
const SHARED_CACHE = 'public, max-age=0, s-maxage=60';

/** 公開中の記事の一覧 */
async function handleArticles(req, res) {
  const wait = take('articles', clientIp(req));
  if (wait) return tooMany(res, wait);
  send(res, 200, { articles: await listPublic() }, { 'Cache-Control': SHARED_CACHE });
}

/** 今出しているお知らせ */
async function handleAnnouncements(req, res) {
  const wait = take('articles', clientIp(req));
  if (wait) return tooMany(res, wait);
  send(res, 200, { announcements: await listActive() }, { 'Cache-Control': SHARED_CACHE });
}

/**
 * 利用状況の集計に1回足す。Cookie は読まない（誰が送ったかは記録しない）。
 * 決まった種類・キー以外は、黙って捨てる（204）。
 */
async function handleEvent(req, res) {
  if (!isJsonRequest(req)) return send(res, 415, { error: 'json only' });
  const wait = take('events', clientIp(req));
  if (wait) return tooMany(res, wait);
  const body = await readJson(req, 512);
  if (isValidEvent(body)) await recordEvent(body);
  send(res, 204);
}

/** 「見る」：今月、みんなが残した悩みの種（星座ごとの人数など。中身は出さない） */
async function handleTogether(req, res) {
  const wait = take('articles', clientIp(req));
  if (wait) return tooMany(res, wait);
  const month = new URL(req.url ?? '', 'http://x').searchParams.get('month') ?? undefined;
  send(res, 200, await together(month), { 'Cache-Control': SHARED_CACHE });
}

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
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  try {
    if (path.startsWith('/api/admin/')) await handleAdmin(req, res, path);
    else if (path === '/api/articles' && req.method === 'GET') await handleArticles(req, res);
    else if (path === '/api/announcements' && req.method === 'GET') await handleAnnouncements(req, res);
    else if (path === '/api/events' && req.method === 'POST') await handleEvent(req, res);
    else if (path === '/api/together' && req.method === 'GET') await handleTogether(req, res);
    else if (path.startsWith('/api/')) await handleApi(req, res, path);
    else if (req.method === 'GET') {
      let p;
      try { p = decodeURIComponent(path); } catch { return send(res, 400, { error: 'bad path' }); }
      serveStatic(res, p);
    } else send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    if (e instanceof HttpError) {
      if (!res.headersSent) send(res, e.status, { error: e.message }, { Connection: 'close' });
      return;
    }
    console.error(e);
    // DB に届かないときは 503（ブラウザ側は送信待ちに残して後で送り直す）
    if (!res.headersSent) send(res, 503, { error: 'unavailable' }, { 'Retry-After': '30' });
  }
});

// ゆっくり送り続けて接続を占有する攻撃（Slowloris）への対策
server.headersTimeout = 10_000;    // ヘッダーを受け取り終わるまで（初期値 60秒）
server.requestTimeout = 15_000;    // 本文まで受け取り終わるまで（初期値 300秒）
server.maxRequestsPerSocket = 100; // 1つの接続で受ける要求の数（初期値 無制限）

setInterval(() => {
  if (rejected) console.warn(`[rate-limit] 直近1分で ${rejected} 件を断りました`);
  rejected = 0;
}, 60_000).unref();

server.listen(PORT, () => console.log(`FORTUNE LAB API: http://localhost:${PORT}`));
