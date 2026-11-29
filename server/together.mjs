// 「見る」：月ごとに、みんなが残した悩みの種を星座ごとに数える。
// 出すのは星座・人数・種の数・キーワード（決まった8つ）の数だけ。文章や見つかった語は出さない。
// 元にするのは「種として記録する」を選んだ人の記録（seeds）だけ。
//
// 今月は seeds からその場で数える。終わった月は together_monthly に確定させた数を出す
// （本人が種を消したり、保存期間で消えたりしても、過去の月の数は変わらない）。

import { pool } from './db.mjs';

/** 吐き出しノートのキーワード（src/data/stars.ts の VENT_CATEGORIES と同じ）。これ以外の文字は出さない */
const TAGS = ['人間関係', '仕事', '恋愛', '家族', '疲れ', '自分のこと', 'お金', '将来'];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SNAPSHOT_EVERY_MS = 10 * 60_000;

/** 日本時間の今月1日（date） */
const THIS_MONTH = "date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo')::date";
/** date（月の1日）→ その月の始まり・終わり（timestamptz） */
const startOf = (m) => `(${m}::timestamp AT TIME ZONE 'Asia/Tokyo')`;
const endOf = (m) => `((${m} + interval '1 month')::timestamp AT TIME ZONE 'Asia/Tokyo')`;

/* ---------- 月ごとの確定（together_monthly） ---------- */

/** 1か月分を seeds から数え直して together_monthly に書く（その月の行を入れ替える） */
async function snapshotMonth(client, month) {
  const win = `recorded_at >= ${startOf('$1::date')} AND recorded_at < LEAST(${endOf('$1::date')}, now())`;
  await client.query('DELETE FROM together_monthly WHERE month = $1', [month]);
  await client.query(`
    INSERT INTO together_monthly (month, star, people, seeds, tags)
    SELECT $1::date, s.star, count(DISTINCT s.user_id), count(*),
      COALESCE((SELECT jsonb_object_agg(t.tag, t.n) FROM (
        SELECT tag, count(*)::int AS n FROM seeds s2, unnest(s2.tags) AS tag
        WHERE s2.star = s.star AND ${win.replaceAll('recorded_at', 's2.recorded_at')} AND tag = ANY($2) GROUP BY tag) t), '{}')
    FROM seeds s WHERE ${win.replaceAll('recorded_at', 's.recorded_at')} GROUP BY s.star
    UNION ALL
    SELECT $1::date, '_all', count(DISTINCT user_id), count(*), '{}' FROM seeds WHERE ${win} HAVING count(*) > 0`,
  [month, TAGS]);
}

let lastSnapshot = 0;

/**
 * 確定の数をそろえる（最大10分に1回）
 *   - 今月：数え直す（途中経過）
 *   - 終わった月で、まだ確定していないもの（月が変わった直後の先月・この機能より前の月）：一度だけ数えて確定
 */
async function ensureSnapshots() {
  if (Date.now() - lastSnapshot < SNAPSHOT_EVERY_MS) return;
  lastSnapshot = Date.now();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      SELECT m::text AS month FROM (
        SELECT DISTINCT date_trunc('month', recorded_at AT TIME ZONE 'Asia/Tokyo')::date AS m FROM seeds
        WHERE recorded_at < ${startOf(THIS_MONTH)}
      ) past
      WHERE NOT EXISTS (
        -- 月が終わった後に数えた行があれば、確定済み
        SELECT 1 FROM together_monthly t WHERE t.month = past.m AND t.updated_at >= ${endOf('past.m')}
      )
      UNION SELECT ${THIS_MONTH}::text`);
    for (const r of rows) await snapshotMonth(client, r.month);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    lastSnapshot = 0;
    throw e;
  } finally {
    client.release();
  }
}

/* ---------- 画面に出す形 ---------- */

const tagList = (obj) => Object.entries(obj ?? {}).filter(([t]) => TAGS.includes(t))
  .map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n).slice(0, 3);

/** 見られる月（新しい順、最大12か月）。今月を必ず含む */
async function availableMonths() {
  const { rows } = await pool.query(`
    SELECT to_char(m, 'YYYY-MM') AS month FROM (
      SELECT month AS m FROM together_monthly WHERE star = '_all'
      UNION SELECT ${THIS_MONTH}
    ) x ORDER BY m DESC LIMIT 12`);
  return rows.map((r) => r.month);
}

/** 今月：seeds からその場で。比べる相手は「先月の同じ日時まで」 */
async function currentMonth() {
  const from = startOf(THIS_MONTH);
  const prevFrom = `(date_trunc('month', (now() AT TIME ZONE 'Asia/Tokyo') - interval '1 month') AT TIME ZONE 'Asia/Tokyo')`;
  const [byStar, prev, tags, totals, range] = await Promise.all([
    pool.query(`SELECT star, count(*)::int AS seeds, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${from} AND recorded_at <= now() GROUP BY star`),
    pool.query(`SELECT star, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${prevFrom} AND recorded_at <= now() - interval '1 month' GROUP BY star`),
    pool.query(`SELECT star, tag, count(*)::int AS n FROM seeds, unnest(tags) AS tag
      WHERE recorded_at >= ${from} AND recorded_at <= now() AND tag = ANY($1) GROUP BY star, tag`, [TAGS]),
    pool.query(`SELECT count(*)::int AS seeds, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${from} AND recorded_at <= now()`),
    pool.query(`SELECT to_char(${THIS_MONTH}, 'YYYY-MM') AS month, to_char(${THIS_MONTH}, 'YYYY-MM-DD') AS from,
      to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS to`),
  ]);
  const prevBy = new Map(prev.rows.map((r) => [r.star, r.people]));
  const tagsBy = new Map();
  for (const r of tags.rows) {
    if (!tagsBy.has(r.star)) tagsBy.set(r.star, {});
    tagsBy.get(r.star)[r.tag] = r.n;
  }
  return {
    ...range.rows[0],
    final: false,
    compare: 'sameDayLastMonth',
    totals: totals.rows[0],
    stars: byStar.rows.map((r) => ({
      star: r.star, seeds: r.seeds, people: r.people, prevPeople: prevBy.get(r.star) ?? 0, tags: tagList(tagsBy.get(r.star)),
    })),
  };
}

/** 終わった月：確定した数。比べる相手は「前の月（1か月分）」 */
async function pastMonth(month) {
  const m = `${month}-01`;
  const [rows, prev] = await Promise.all([
    pool.query('SELECT star, people, seeds, tags FROM together_monthly WHERE month = $1::date', [m]),
    pool.query("SELECT star, people FROM together_monthly WHERE month = ($1::date - interval '1 month')::date", [m]),
  ]);
  const prevBy = new Map(prev.rows.map((r) => [r.star, r.people]));
  const all = rows.rows.find((r) => r.star === '_all');
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)); // 月末
  return {
    month,
    from: m,
    to: end.toISOString().slice(0, 10),
    final: true,
    compare: 'previousMonth',
    totals: { seeds: all?.seeds ?? 0, people: all?.people ?? 0 },
    stars: rows.rows.filter((r) => r.star !== '_all').map((r) => ({
      star: r.star, seeds: r.seeds, people: r.people, prevPeople: prevBy.get(r.star) ?? 0, tags: tagList(r.tags),
    })),
  };
}

/** month：'YYYY-MM'。省略・今月なら今月の途中経過 */
export async function together(month) {
  await ensureSnapshots();
  const months = await availableMonths();
  const current = months[0];
  const want = MONTH_RE.test(month ?? '') && months.includes(month) ? month : current;
  const data = want === current ? await currentMonth() : await pastMonth(want);
  return { ...data, months };
}
