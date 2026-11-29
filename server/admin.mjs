// 管理者のログインと、管理画面向けの API（/api/admin/*）。
//
// 管理者は1人で、パスワードのハッシュを環境変数 ADMIN_PASSWORD_HASH に置く（npm run admin:password で作る）。
// ログインすると合言葉を httpOnly Cookie（Path=/api/admin、SameSite=Strict）で渡し、DB には合言葉のハッシュだけを置く。
//
//   POST   /api/admin/login                { password }
//   POST   /api/admin/logout
//   GET    /api/admin/me                   ログイン中なら 200
//   GET    /api/admin/articles             下書き・予約を含むすべての記事
//   PUT    /api/admin/articles/:star/:slug 記事の保存（追加・更新）
//   DELETE /api/admin/articles/:star/:slug 記事の削除

import { createHash, randomBytes } from 'node:crypto';
import { pool } from './db.mjs';
import { deleteArticle, listAll, saveArticle } from './articles.mjs';
import { isJsonRequest, parseCookies, readJson, send, tooMany } from './http.mjs';
import { verifyPassword } from './password.mjs';
import { clientIp, take } from './rateLimit.mjs';

const COOKIE = 'fl_admin';
const SESSION_DAYS = 7;
const IS_PROD = process.env.NODE_ENV === 'production';
const PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH ?? '';
const ARTICLE_BODY_LIMIT = 64 * 1024;

const hashToken = (token) => createHash('sha256').update(token).digest();

/* ---------- セッション ---------- */

function setSessionCookie(res, token, maxAge) {
  res.setHeader('Set-Cookie', [
    `${COOKIE}=${token}`, 'Path=/api/admin', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`,
    ...(IS_PROD ? ['Secure'] : []),
  ].join('; '));
}

async function isLoggedIn(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return false;
  const { rowCount } = await pool.query(
    'SELECT 1 FROM admin_sessions WHERE token_hash = $1 AND expires_at > now()', [hashToken(token)]);
  return rowCount > 0;
}

/* ---------- ルーティング ---------- */

export async function handleAdmin(req, res, path) {
  if (!PASSWORD_HASH) return send(res, 404, { error: 'admin disabled' }); // 設定がなければ管理画面は使えない

  if (req.method !== 'GET' && !isJsonRequest(req)) return send(res, 415, { error: 'json only' });
  const ip = clientIp(req);

  if (req.method === 'POST' && path === '/api/admin/login') {
    const wait = take('login', ip); // パスワードの総当たり対策
    if (wait) return tooMany(res, wait);
    const body = await readJson(req, 1024);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password || !(await verifyPassword(password, PASSWORD_HASH))) {
      return send(res, 401, { error: 'パスワードが違います' });
    }
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1, now() + interval '${SESSION_DAYS} days')`,
      [hashToken(token)]);
    await pool.query('DELETE FROM admin_sessions WHERE expires_at < now()'); // 期限切れの片付け
    setSessionCookie(res, token, SESSION_DAYS * 86400);
    return send(res, 204);
  }

  const wait = take('admin', ip);
  if (wait) return tooMany(res, wait);

  if (req.method === 'POST' && path === '/api/admin/logout') {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashToken(token)]);
    setSessionCookie(res, '', 0);
    return send(res, 204);
  }

  if (!(await isLoggedIn(req))) return send(res, 401, { error: 'ログインしてください' });

  if (req.method === 'GET' && path === '/api/admin/me') return send(res, 200, { ok: true });
  if (req.method === 'GET' && path === '/api/admin/articles') return send(res, 200, { articles: await listAll() });

  const m = path.match(/^\/api\/admin\/articles\/([^/]+)\/([^/]+)$/);
  if (m) {
    const [star, slug] = [m[1], m[2]].map((x) => decodeURIComponent(x));
    if (req.method === 'PUT') {
      const body = await readJson(req, ARTICLE_BODY_LIMIT);
      return send(res, 200, { article: await saveArticle(star, slug, body) });
    }
    if (req.method === 'DELETE') {
      return (await deleteArticle(star, slug)) ? send(res, 204) : send(res, 404, { error: 'not found' });
    }
  }
  return send(res, 404, { error: 'not found' });
}
