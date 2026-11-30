// 管理者のパスワードを設定し直す（npm run admin:password）。パスワードを忘れたとき・最初の設定に使う。
//
//   npm run admin:password                  ランダムなパスワードを作って表示する
//   npm run admin:password -- <パスワード>   指定したパスワードを使う（20文字以上）
//
// 新しいパスワードのハッシュを DB（admin_credentials）に保存し、ログイン中の端末をすべてログアウトさせる。
// パスワードそのものはどこにも保存しない。表示されたものを控えておくこと。
// サーバーの起動し直しは要らない。ふだんの変更は管理画面の「アカウント」から行う。

import { randomBytes } from 'node:crypto';
import { pool, startNodePool } from './db.mjs';
import { PASSWORD_MIN, storePassword } from './admin.mjs';

const given = process.argv[2];
if (given !== undefined && given.length < PASSWORD_MIN) {
  console.error(`パスワードは${PASSWORD_MIN}文字以上にしてください。`);
  process.exit(1);
}
const password = given ?? randomBytes(18).toString('base64url');

startNodePool();

try {
  await storePassword(password);
  const { rowCount } = await pool.query('DELETE FROM admin_sessions');
  console.log(`管理者のパスワードを設定しました。ログイン中だった ${rowCount} 台の端末をログアウトさせました。`);
  if (!given) console.log(`管理者のパスワード: ${password}\n（この画面にしか出ません。控えておいてください）`);
} finally {
  await pool.end();
}
process.exit(0); // 回数制限のタイマーなどを待たずに終わる
