// 管理者のパスワードのハッシュ（scrypt）。DB に接続しないので、スクリプトからも使える。
//
// Cloudflare Workers の無料プランは1リクエストの CPU 時間が10ミリ秒までなので、照合を軽く（N=2^11、約3ミリ秒）している。
// その分、パスワードは長くする（20文字以上。npm run admin:password は24文字のランダムな文字列を作る）。
// 照合には、保存したハッシュに書かれた N・r・p を使うので、以前の重い設定のハッシュもそのまま照合できる
// （ただし Workers では時間が足りないことがあるので、npm run admin:password で作り直す）。

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const MAXMEM = 64 * 1024 * 1024;

/** 'scrypt:N:r:p:<salt>:<hash>'（base64url） */
export async function hashPassword(password) {
  const N = 2 ** 11, r = 8, p = 1;
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32, { N, r, p, maxmem: MAXMEM });
  return ['scrypt', N, r, p, salt.toString('base64url'), hash.toString('base64url')].join(':');
}

export async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = stored.split(':');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return timingSafeEqual(actual, expected);
}
