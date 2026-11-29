// IP アドレスごとの回数制限（トークンバケット）。API サーバー1台のメモリで数える。
// 複数台・サーバーレスにするときは、Upstash Redis などの共有の場所で数えるように置き換える。

/**
 * 上限。capacity 回まで続けて送れて、per ミリ秒で capacity 回分まで回復する。
 * 環境変数 RATE_LIMIT_SCALE で全体を何倍にもできる（攻撃中に 0.5 などへ絞る）。
 */
const SCALE = Number(process.env.RATE_LIMIT_SCALE ?? 1);
const MIN = 60_000;
const HOUR = 60 * MIN;
export const LIMITS = {
  state:   { capacity: 30, per: MIN },   // ページを開いたときの状態取得
  write:   { capacity: 60, per: MIN },   // 種・生まれ月の保存と削除
  bulk:    { capacity: 10, per: HOUR },  // まとめて保存（初回の移行）
  newUser: { capacity: 20, per: HOUR },  // 新しい匿名 ID を作る
  articles: { capacity: 60, per: MIN },  // 記事の一覧（公開側）
  events:  { capacity: 120, per: MIN },  // 利用状況の集計（閲覧・クリックなど）
  login:   { capacity: 5, per: 15 * MIN }, // 管理者のログイン（パスワードの総当たり対策）
  password: { capacity: 5, per: 15 * MIN }, // パスワードの変更（今のパスワードの総当たり対策）
  admin:   { capacity: 120, per: MIN },  // 管理画面の操作
};

const MAX_KEYS = 100_000; // メモリを使いすぎないための上限
const buckets = new Map(); // key -> { tokens, at }

/**
 * 1回分を使う。使えたら 0、使えなければ「あと何秒待てば使えるか」を返す。
 * @param {keyof typeof LIMITS} kind
 * @param {string} ip
 */
export function take(kind, ip) {
  const { capacity: base, per } = LIMITS[kind];
  const capacity = Math.max(1, Math.floor(base * SCALE));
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
    const drop = buckets.size - MAX_KEYS;
    let i = 0;
    for (const k of buckets.keys()) {
      if (i++ >= drop) break;
      buckets.delete(k);
    }
  }

  if (b.tokens >= 1) {
    b.tokens -= 1;
    return 0;
  }
  return Math.ceil((1 - b.tokens) / rate / 1000);
}

/** 満タンに戻ったものを定期的に捨てる */
setInterval(() => {
  const now = Date.now();
  for (const [key, b] of buckets) {
    const kind = key.slice(0, key.indexOf(':'));
    const limit = LIMITS[kind];
    if (limit && now - b.at > limit.per) buckets.delete(key);
  }
}, MIN).unref();

/* ---------- 送り主の IP アドレス ---------- */

/**
 * 環境変数 TRUST_PROXY で、どのヘッダーを信じるかを決める。
 *   未設定      … 接続元の IP をそのまま使う（前段にプロキシがないとき・開発中）
 *   cloudflare … CF-Connecting-IP を使う
 *   xff        … X-Forwarded-For の先頭を使う（Vercel / Render など）
 * ヘッダーは誰でも書けるので、サーバーがプロキシからしか接続を受けない設定のときだけ使うこと。
 */
const TRUST_PROXY = process.env.TRUST_PROXY ?? '';

/** 送り主の IP アドレスそのもの（表示用） */
export function rawClientIp(req) {
  let ip = '';
  if (TRUST_PROXY === 'cloudflare') ip = String(req.headers['cf-connecting-ip'] ?? '');
  else if (TRUST_PROXY === 'xff') ip = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  ip = ip || req.socket.remoteAddress || 'unknown';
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
