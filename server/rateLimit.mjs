// IP アドレスごとの回数制限。
//
// - 期間の短いもの（1分）：サーバーのメモリで数える（トークンバケット）。
//   Cloudflare Workers では拠点・インスタンスごとの数になるので、大量のアクセスは Cloudflare の手前の防御に任せる。
// - 期間の長いもの（15分〜1時間。ログイン・パスワード変更・新しい匿名 ID・まとめて保存）：DB の rate_limits で数える。
//   どの拠点から来ても同じ数になるので、パスワードの総当たりなどを確実に止められる。

import { pool } from './db.mjs';

/**
 * 上限。capacity 回まで。per ミリ秒で区切る（DB のものは区切りごと、メモリのものは少しずつ回復）。
 * 環境変数 RATE_LIMIT_SCALE で全体を何倍にもできる（攻撃中に 0.5 などへ絞る）。
 */
const SCALE = Number(process.env.RATE_LIMIT_SCALE ?? 1);
const MIN = 60_000;
const HOUR = 60 * MIN;
export const LIMITS = {
  state:    { capacity: 30, per: MIN },              // ページを開いたときの状態取得
  write:    { capacity: 60, per: MIN },              // 種・生まれ月の保存と削除
  articles: { capacity: 60, per: MIN },              // 記事・お知らせ・見るの一覧（公開側）
  events:   { capacity: 120, per: MIN },             // 利用状況の集計（閲覧・クリックなど）
  admin:    { capacity: 120, per: MIN },             // 管理画面の操作
  bulk:     { capacity: 10, per: HOUR, db: true },     // まとめて保存（初回の移行）
  newUser:  { capacity: 20, per: HOUR, db: true },     // 新しい匿名 ID を作る
  login:    { capacity: 5, per: 15 * MIN, db: true },  // 管理者のログイン（パスワードの総当たり対策）
  password: { capacity: 5, per: 15 * MIN, db: true },  // パスワードの変更（今のパスワードの総当たり対策）
};

const capacityOf = (kind) => Math.max(1, Math.floor(LIMITS[kind].capacity * SCALE));

/* ---------- メモリで数える（短い期間） ---------- */

const MAX_KEYS = 100_000; // メモリを使いすぎないための上限
const buckets = new Map(); // key -> { tokens, at }

function takeMemory(kind, ip) {
  const { per } = LIMITS[kind];
  const capacity = capacityOf(kind);
  const rate = capacity / per; // 1ミリ秒あたりの回復量
  const key = `${kind}:${ip}`;
  const now = Date.now();

  let b = buckets.get(key);
  if (b) {
    b.tokens = Math.min(capacity, b.tokens + (now - b.at) * rate);
    b.at = now;
    buckets.delete(key); // 入れ直して「最近使った順」の末尾にする
  } else {
    b = { tokens: capacity, at: now };
  }
  buckets.set(key, b);

  if (buckets.size > MAX_KEYS) {
    // いちばん長く使われていないものから捨てる（Map は入れた順に並ぶ）
    let drop = buckets.size - MAX_KEYS;
    for (const k of buckets.keys()) {
      if (drop-- <= 0) break;
      buckets.delete(k);
    }
  }

  if (b.tokens >= 1) {
    b.tokens -= 1;
    return 0;
  }
  return Math.ceil((1 - b.tokens) / rate / 1000);
}

/* ---------- DB で数える（長い期間） ---------- */

async function takeDb(kind, ip) {
  const { per } = LIMITS[kind];
  const windowStart = new Date(Math.floor(Date.now() / per) * per);
  const { rows } = await pool.query(`
    INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1
    RETURNING count`, [`${kind}:${ip}`, windowStart]);
  // ときどき古い行を片付ける（期間の最長は1時間なので、1日より前は要らない）
  if (Math.random() < 0.01) await pool.query("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
  if (rows[0].count <= capacityOf(kind)) return 0;
  return Math.ceil((windowStart.getTime() + per - Date.now()) / 1000);
}

/**
 * 1回分を使う。使えたら 0、使えなければ「あと何秒待てば使えるか」を返す。
 * @param {keyof typeof LIMITS} kind
 * @param {string} ip
 * @returns {Promise<number>}
 */
export async function take(kind, ip) {
  return LIMITS[kind].db ? takeDb(kind, ip) : takeMemory(kind, ip);
}

/* ---------- 送り主の IP アドレス ---------- */

/**
 * 環境変数 TRUST_PROXY で、どのヘッダーを信じるかを決める。
 *   未設定      … 接続元の IP をそのまま使う（前段にプロキシがないとき・開発中）
 *   cloudflare … CF-Connecting-IP を使う（Cloudflare Workers ではこれ。wrangler.jsonc で設定）
 *   xff        … X-Forwarded-For の先頭を使う（Vercel / Render など）
 * ヘッダーは誰でも書けるので、サーバーがプロキシからしか接続を受けない設定のときだけ使うこと。
 */
const TRUST_PROXY = process.env.TRUST_PROXY ?? '';

/** 送り主の IP アドレスそのもの（表示用） */
export function rawClientIp(req) {
  let ip = '';
  if (TRUST_PROXY === 'cloudflare') ip = String(req.headers['cf-connecting-ip'] ?? '');
  else if (TRUST_PROXY === 'xff') ip = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  ip = ip || req.socket?.remoteAddress || 'unknown';
  return ip.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1').slice(0, 64);
}

/** 回数制限で数える単位（IPv6 は /64 でまとめる） */
export function clientIp(req) {
  return groupKey(rawClientIp(req));
}

/**
 * 数える単位。IPv4 はそのまま、IPv6 は /64 でまとめる
 * （1人が大量の IPv6 アドレスを持てるため）。
 */
export function groupKey(ip) {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
