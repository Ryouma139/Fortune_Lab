// 「見る」：今月（日本時間の1日〜今）に、みんなが残した悩みの種を星座ごとに数える。
// 出すのは星座・人数・種の数・キーワード（決まった8つ）の数だけ。文章や見つかった語は出さない。
// 元にするのは「種として記録する」を選んだ人の記録（seeds）だけ。

import { pool } from './db.mjs';

/** 吐き出しノートのキーワード（src/data/stars.ts の VENT_CATEGORIES と同じ）。これ以外の文字は出さない */
const TAGS = ['人間関係', '仕事', '恋愛', '家族', '疲れ', '自分のこと', 'お金', '将来'];

const MONTH_START = "(date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')";
const PREV_START = "(date_trunc('month', (now() AT TIME ZONE 'Asia/Tokyo') - interval '1 month') AT TIME ZONE 'Asia/Tokyo')";

export async function together() {
  const [byStar, prev, tags, totals, range] = await Promise.all([
    pool.query(`SELECT star, count(*)::int AS seeds, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${MONTH_START} AND recorded_at <= now() GROUP BY star`),
    // 先月の同じ日時まで（比べるため）
    pool.query(`SELECT star, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${PREV_START} AND recorded_at <= now() - interval '1 month' GROUP BY star`),
    pool.query(`SELECT star, tag, count(*)::int AS n FROM seeds, unnest(tags) AS tag
      WHERE recorded_at >= ${MONTH_START} AND recorded_at <= now() AND tag = ANY($1) GROUP BY star, tag`, [TAGS]),
    pool.query(`SELECT count(*)::int AS seeds, count(DISTINCT user_id)::int AS people FROM seeds
      WHERE recorded_at >= ${MONTH_START} AND recorded_at <= now()`),
    pool.query(`SELECT to_char(${MONTH_START} AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS from,
      to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS to`),
  ]);
  const prevBy = new Map(prev.rows.map((r) => [r.star, r.people]));
  const tagsBy = new Map();
  for (const r of tags.rows) {
    if (!tagsBy.has(r.star)) tagsBy.set(r.star, []);
    tagsBy.get(r.star).push({ tag: r.tag, n: r.n });
  }
  return {
    from: range.rows[0].from,
    to: range.rows[0].to,
    totals: totals.rows[0],
    stars: byStar.rows.map((r) => ({
      star: r.star, seeds: r.seeds, people: r.people, prevPeople: prevBy.get(r.star) ?? 0,
      tags: (tagsBy.get(r.star) ?? []).sort((a, b) => b.n - a.n).slice(0, 3),
    })),
  };
}
