// 管理者のパスワードを作り、そのハッシュを .env の ADMIN_PASSWORD_HASH に書く（npm run admin:password）。
//
//   npm run admin:password            ランダムなパスワードを作って表示する
//   npm run admin:password -- <パスワード>  指定したパスワードを使う（12文字以上）
//
// パスワードそのものはどこにも保存しない。表示されたものを控えておくこと。
// 書き換えた後は API サーバーを起動し直す。

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hashPassword } from './password.mjs';

const ENV = new URL('../.env', import.meta.url);
const given = process.argv[2];
if (given !== undefined && given.length < 12) {
  console.error('パスワードは12文字以上にしてください。');
  process.exit(1);
}
const password = given ?? randomBytes(18).toString('base64url');
const hash = await hashPassword(password);

const lines = existsSync(ENV) ? readFileSync(ENV, 'utf8').split(/\r?\n/) : [];
const i = lines.findIndex((l) => l.startsWith('ADMIN_PASSWORD_HASH='));
if (i >= 0) lines[i] = `ADMIN_PASSWORD_HASH=${hash}`;
else lines.push('', '# 管理者のパスワードのハッシュ（npm run admin:password で作る）', `ADMIN_PASSWORD_HASH=${hash}`);
writeFileSync(ENV, lines.join('\n').replace(/\n*$/, '\n'));

console.log('.env の ADMIN_PASSWORD_HASH を書き換えました。API サーバーを起動し直してください。');
if (!given) console.log(`管理者のパスワード: ${password}\n（この画面にしか出ません。控えておいてください）`);
