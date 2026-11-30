// server/schema.sql を DB に流す（npm run db:migrate）。何度流しても同じ結果になる。

import { readFileSync } from 'node:fs';
import { pool, startNodePool } from './db.mjs';

startNodePool();

const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
try {
  await pool.query(sql);
  console.log('スキーマを反映しました。');
} finally {
  await pool.end();
}
