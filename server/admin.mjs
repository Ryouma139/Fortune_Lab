// 管理者のログインと、管理画面向けの API（/api/admin/*）。
//
// 管理者は1人。パスワードのハッシュは DB の admin_credentials に置き、管理画面で変えられる。
// DB に無いときだけ、環境変数 ADMIN_PASSWORD_HASH を使う（最初の設定用）。
// 忘れたときは npm run admin:password で DB に新しいパスワードを書く（すべての端末がログアウトされる）。
//
// ログインすると合言葉を httpOnly Cookie（Path=/api/admin、SameSite=Strict）で渡し、DB には合言葉のハッシュだけを置く。
//
//   POST   /api/admin/login                { password }
//   POST   /api/admin/logout               この端末をログアウト
//   GET    /api/admin/me                   ログイン中なら 200
//   PUT    /api/admin/password             { current, next }。変えると、ほかの端末はすべてログアウト
//   GET    /api/admin/sessions             ログイン中の端末の一覧
//   DELETE /api/admin/sessions/:id         その端末をログアウト
//   DELETE /api/admin/sessions             すべての端末（この端末も）をログアウト
//   GET    /api/admin/announcements        お知らせ（予定・終了を含む）
//   POST   /api/admin/announcements        お知らせを追加
//   PUT    /api/admin/announcements/:id    お知らせを更新
//   DELETE /api/admin/announcements/:id    お知らせを削除
//   GET    /api/admin/stats?days=7         利用状況の集計（7 / 30 / 90 日）
//   GET    /api/admin/articles             下書き・予約を含むすべての記事
//   PUT    /api/admin/articles/:star/:slug 記事の保存（追加・更新）
//   DELETE /api/admin/articles/:star/:slug 記事の削除

import { createHash, randomBytes } from 'node:crypto';
import { pool } from './db.mjs';
import { deleteArticle, listAll, saveArticle } from './articles.mjs';
import { createAnnouncement, deleteAnnouncement, listAllAnnouncements, updateAnnouncement } from './announcements.mjs';
import { isJsonRequest, parseCookies, readJson, send, tooMany } from './http.mjs';
import { hashPassword, verifyPassword } from './password.mjs';
import { clientIp, rawClientIp, take } from './rateLimit.mjs';
import { stats } from './events.mjs';

const COOKIE = 'fl_admin';
const SESSION_DAYS = 7;
const IS_PROD = process.env.NODE_ENV === 'production';
const ENV_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH ?? '';
const ARTICLE_BODY_LIMIT = 64 * 1024;
export const PASSWORD_MIN = 20; // 照合を軽くしている分、長さで強さを補う（server/password.mjs）
const PASSWORD_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const hashToken = (token) => createHash('sha256').update(token).digest();

/* ---------- パスワード ---------- */

/** 今のパスワードのハッシュ。DB に無ければ環境変数。どちらも無ければ空（管理画面は使えない） */
async function currentPasswordHash() {
  const { rows } = await pool.query('SELECT password_hash FROM admin_credentials WHERE id = 1');
  return rows[0]?.password_hash ?? ENV_PASSWORD_HASH;
}

/** 新しいパスワードを DB に保存する（npm run admin:password からも使う） */
export async function storePassword(password) {
  const hash = await hashPassword(password);
  await pool.query(
    `INSERT INTO admin_credentials (id, password_hash) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = now()`, [hash]);
}

/* ---------- セッション ---------- */

function setSessionCookie(res, token, maxAge) {
  res.setHeader('Set-Cookie', [
    `${COOKIE}=${token}`, 'Path=/api/admin', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`,
    ...(IS_PROD ? ['Secure'] : []),
  ].join('; '));
}

const tokenHashOf = (req) => {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  return token ? hashToken(token) : null;
};

/** ログイン中なら、その端末のセッション ID。最後に使った日時も更新する（5分に1回まで） */
async function currentSession(req) {
  const h = tokenHashOf(req);
  if (!h) return null;
  const { rows } = await pool.query(
    `UPDATE admin_sessions SET last_seen_at = CASE
       WHEN last_seen_at < now() - interval '5 minutes' THEN now() ELSE last_seen_at END
     WHERE token_hash = $1 AND expires_at > now() RETURNING id`, [h]);
  return rows[0]?.id ?? null;
}

const userAgentOf = (req) => String(req.headers['user-agent'] ?? '').slice(0, 200) || null;

/* ---------- ルーティング ---------- */

export async function handleAdmin(req, res, path) {
  if (req.method !== 'GET' && !isJsonRequest(req)) return send(res, 415, { error: 'json only' });
  const ip = clientIp(req);

  if (req.method === 'POST' && path === '/api/admin/login') {
    const wait = await take('login', ip); // パスワードの総当たり対策
    if (wait) return tooMany(res, wait);
    const stored = await currentPasswordHash();
    if (!stored) return send(res, 404, { error: 'admin disabled' });
    const body = await readJson(req, 1024);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password || !(await verifyPassword(password, stored))) {
      return send(res, 401, { error: 'パスワードが違います' });
    }
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO admin_sessions (token_hash, expires_at, user_agent, ip)
       VALUES ($1, now() + interval '${SESSION_DAYS} days', $2, $3)`,
      [hashToken(token), userAgentOf(req), rawClientIp(req)]);
    await pool.query('DELETE FROM admin_sessions WHERE expires_at < now()'); // 期限切れの片付け
    setSessionCookie(res, token, SESSION_DAYS * 86400);
    return send(res, 204);
  }

  const wait = await take('admin', ip);
  if (wait) return tooMany(res, wait);

  if (req.method === 'POST' && path === '/api/admin/logout') {
    const h = tokenHashOf(req);
    if (h) await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [h]);
    setSessionCookie(res, '', 0);
    return send(res, 204);
  }

  const sessionId = await currentSession(req);
  if (!sessionId) {
    // パスワードがまだ設定されていなければ、管理画面そのものが使えない
    if (!(await currentPasswordHash())) return send(res, 404, { error: 'admin disabled' });
    return send(res, 401, { error: 'ログインしてください' });
  }

  if (req.method === 'GET' && path === '/api/admin/me') return send(res, 200, { ok: true });

  /* ----- パスワードの変更 ----- */
  if (req.method === 'PUT' && path === '/api/admin/password') {
    const w = await take('password', ip); // 今のパスワードの総当たりも防ぐ
    if (w) return tooMany(res, w);
    const body = await readJson(req, 2048);
    const current = typeof body?.current === 'string' ? body.current : '';
    const next = typeof body?.next === 'string' ? body.next : '';
    if (!current || !(await verifyPassword(current, await currentPasswordHash()))) {
      return send(res, 400, { error: '今のパスワードが違います' });
    }
    if (next.length < PASSWORD_MIN || next.length > PASSWORD_MAX) {
      return send(res, 400, { error: `新しいパスワードは${PASSWORD_MIN}〜${PASSWORD_MAX}文字にしてください` });
    }
    if (next === current) return send(res, 400, { error: '今と同じパスワードです' });
    await storePassword(next);
    // 漏れたかもしれないパスワードで入っている端末を残さないよう、この端末以外はログアウト
    const { rowCount } = await pool.query('DELETE FROM admin_sessions WHERE id <> $1', [sessionId]);
    return send(res, 200, { loggedOut: rowCount });
  }

  /* ----- ログイン中の端末 ----- */
  if (req.method === 'GET' && path === '/api/admin/sessions') {
    const { rows } = await pool.query(
      `SELECT id, created_at, last_seen_at, expires_at, user_agent, ip FROM admin_sessions
       WHERE expires_at > now() ORDER BY last_seen_at DESC`);
    return send(res, 200, {
      sessions: rows.map((r) => ({
        id: r.id, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at,
        userAgent: r.user_agent, ip: r.ip, current: r.id === sessionId,
      })),
    });
  }
  if (req.method === 'DELETE' && path === '/api/admin/sessions') {
    await pool.query('DELETE FROM admin_sessions');
    setSessionCookie(res, '', 0);
    return send(res, 204);
  }
  const s = path.match(/^\/api\/admin\/sessions\/([^/]+)$/);
  if (s && req.method === 'DELETE') {
    if (!UUID_RE.test(s[1])) return send(res, 404, { error: 'not found' });
    const { rowCount } = await pool.query('DELETE FROM admin_sessions WHERE id = $1', [s[1]]);
    if (s[1] === sessionId) setSessionCookie(res, '', 0);
    return rowCount ? send(res, 204) : send(res, 404, { error: 'not found' });
  }

  /* ----- 数字 ----- */
  if (req.method === 'GET' && path === '/api/admin/stats') {
    const days = Number(new URL(req.url ?? '', 'http://x').searchParams.get('days'));
    return send(res, 200, await stats([7, 30, 90].includes(days) ? days : 7));
  }

  /* ----- お知らせ ----- */
  if (path === '/api/admin/announcements') {
    if (req.method === 'GET') return send(res, 200, { announcements: await listAllAnnouncements() });
    if (req.method === 'POST') return send(res, 200, { announcement: await createAnnouncement(await readJson(req, 4096)) });
  }
  const an = path.match(/^\/api\/admin\/announcements\/([^/]+)$/);
  if (an) {
    if (req.method === 'PUT') {
      const saved = await updateAnnouncement(an[1], await readJson(req, 4096));
      return saved ? send(res, 200, { announcement: saved }) : send(res, 404, { error: 'not found' });
    }
    if (req.method === 'DELETE') {
      return (await deleteAnnouncement(an[1])) ? send(res, 204) : send(res, 404, { error: 'not found' });
    }
  }

  /* ----- 記事 ----- */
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
