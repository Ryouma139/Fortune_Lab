// 利用状況の集計。サイトから届いた出来事を、日付・種類・キーごとの回数として足していく。
// 誰が送ったかは記録しない（Cookie も読まない）。決まった種類・決まったキーしか受け付けない。

import { pool } from './db.mjs';
import { STAR_IDS } from './http.mjs';

/** 記事を開いたときの「どこから」 */
const SOURCES = new Set(['posts', 'vent', 'star', 'list', 'related', 'self', 'growth', 'seeds', 'other', 'direct']);
/** PR ボタンの置き場所（src/data/pr.ts の prButton） */
const PR_PLACES = new Set(['top', 'article', 'article-side', 'star', 'growth', 'seeds']);
const ARTICLE_ID = /^[a-z]+\/[a-z0-9][a-z0-9-]{0,47}$/;

/** 種類ごとに、受け付けるキーと「どこから」 */
const RULES = {
  article_view: { key: (k) => ARTICLE_ID.test(k) && STAR_IDS.has(k.split('/')[0]), source: (s) => SOURCES.has(s) },
  vent: { key: (k) => STAR_IDS.has(k), source: (s) => s === '' },
  vent_no_match: { key: (k) => k === '', source: (s) => s === '' },
  quiz_done: { key: (k) => STAR_IDS.has(k) || k === 'none', source: (s) => s === '' },
  pr_click: { key: (k) => PR_PLACES.has(k), source: (s) => s === '' },
  card_draw: { key: (k) => STAR_IDS.has(k), source: (s) => s === '' },
};

export const EVENT_NAMES = Object.keys(RULES);

/** 受け付けたら true。形が違うものは false（数えない） */
export function isValidEvent(v) {
  if (typeof v !== 'object' || v === null) return false;
  const rule = RULES[v.event];
  const key = v.key ?? '';
  const source = v.source ?? '';
  return !!rule && typeof key === 'string' && typeof source === 'string' && rule.key(key) && rule.source(source);
}

const TODAY = "(now() AT TIME ZONE 'Asia/Tokyo')::date";

export async function recordEvent(v) {
  const params = [v.event, v.key ?? '', v.source ?? ''];
  // 記事の閲覧は、実在する記事だけ数える（でたらめな ID で行が増えないように）
  const guard = v.event === 'article_view' ? 'WHERE EXISTS (SELECT 1 FROM articles WHERE id = $2)' : '';
  await pool.query(`
    INSERT INTO events_daily (day, event, key, source, count)
    SELECT ${TODAY}, $1, $2, $3, 1 ${guard}
    ON CONFLICT (day, event, key, source) DO UPDATE SET count = events_daily.count + 1`, params);
}

/** 管理画面の「数字」。直近 days 日（今日を含む） */
export async function stats(days) {
  const since = `${TODAY} - ${days - 1}`;
  const [totals, daily, byKey, articles] = await Promise.all([
    pool.query(`SELECT event, sum(count)::int AS n FROM events_daily WHERE day >= ${since} GROUP BY event`),
    pool.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, event, sum(count)::int AS n FROM events_daily
      WHERE day >= ${since} GROUP BY day, event ORDER BY day`),
    pool.query(`SELECT event, key, source, sum(count)::int AS n FROM events_daily
      WHERE day >= ${since} GROUP BY event, key, source`),
    pool.query('SELECT id, title, no FROM articles'),
  ]);
  return {
    days,
    totals: Object.fromEntries(totals.rows.map((r) => [r.event, r.n])),
    daily: daily.rows,
    byKey: byKey.rows,
    articles: Object.fromEntries(articles.rows.map((r) => [r.id, { title: r.title, no: r.no }])),
  };
}
