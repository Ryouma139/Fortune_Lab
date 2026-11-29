// 記事。公開側の一覧（GET /api/articles）と、管理画面からの保存・削除。

import { pool } from './db.mjs';
import { HttpError, STAR_IDS } from './http.mjs';

const KINDS = new Set(['worry', 'self', 'growth']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

const COLUMNS = `id, star, slug, kind, no, title, tags, keywords, target_keywords, body, status,
  published_at, updated_at`;

/** 公開側に出すもの：公開済みで、公開日時を過ぎたもの */
const SQL_PUBLIC = `SELECT ${COLUMNS} FROM articles
  WHERE status = 'published' AND published_at <= now() ORDER BY no DESC`;
const SQL_ALL = `SELECT ${COLUMNS} FROM articles ORDER BY no DESC`;

/** 日本時間の日付（YYYY-MM-DD） */
const jstDate = (d) => new Date(new Date(d).getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/** DB の行 → 画面で使う形（src/types.ts の Article） */
function toArticle(r, { admin = false } = {}) {
  const a = {
    id: r.id, star: r.star, slug: r.slug, kind: r.kind, no: r.no, title: r.title,
    tags: r.tags, keywords: r.keywords,
    ...(r.target_keywords.length ? { targetKeywords: r.target_keywords } : {}),
    updated: jstDate(r.updated_at),
    ...(r.published_at ? { publishedAt: new Date(r.published_at).toISOString() } : {}),
    ...(r.body ? { body: r.body } : {}),
  };
  return admin ? { ...a, status: r.status } : a;
}

export async function listPublic() {
  const { rows } = await pool.query(SQL_PUBLIC);
  return rows.map((r) => toArticle(r));
}

export async function listAll() {
  const { rows } = await pool.query(SQL_ALL);
  return rows.map((r) => toArticle(r, { admin: true }));
}

/* ---------- 入力チェック（src/types.ts の ArticleInput / ArticleBody と同じ形） ---------- */

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v, max, { optional = false, min = 0 } = {}) =>
  (optional && v === undefined) || (typeof v === 'string' && v.length >= min && v.length <= max);
const strArr = (v, maxItems, maxLen) =>
  Array.isArray(v) && v.length <= maxItems && v.every((x) => typeof x === 'string' && x.length >= 1 && x.length <= maxLen);

function bodyErrors(b) {
  const e = [];
  if (!isObj(b)) return ['本文の形が正しくありません'];
  if (!str(b.lead, 4000, { min: 1 })) e.push('リードは1〜4000文字');
  if (!str(b.ventPrompt, 300, { min: 1 })) e.push('吐き出しの問いかけは1〜300文字');
  if (!str(b.ventPlaceholder, 300, { optional: true })) e.push('吐き出し欄の例文は300文字まで');
  if (b.reading !== undefined && !(isObj(b.reading) && str(b.reading.fortune, 1000, { optional: true }) && str(b.reading.habit, 1000, { optional: true }))) {
    e.push('星座の声・思考のクセは1000文字まで');
  }
  if (!(isObj(b.experiment) && str(b.experiment.action, 200, { min: 1 }) && str(b.experiment.detail, 3000))) {
    e.push('今日の実験は、行動1〜200文字・説明3000文字まで');
  }
  if (b.cta !== undefined && !(isObj(b.cta) && str(b.cta.heading, 100, { min: 1 }) && strArr(b.cta.points, 10, 200))) {
    e.push('話して整理の案内は、見出し1〜100文字・項目10個まで');
  }
  if (b.next !== undefined && !(Array.isArray(b.next) && b.next.length <= 12 && b.next.every((x) => STAR_IDS.has(x)))) {
    e.push('次に読む星座が正しくありません');
  }
  if (b.faq !== undefined && !(Array.isArray(b.faq) && b.faq.length <= 20 &&
    b.faq.every((f) => isObj(f) && str(f.q, 200, { min: 1 }) && str(f.a, 3000, { min: 1 })))) {
    e.push('よくある質問は20個まで（質問1〜200文字・答え1〜3000文字）');
  }
  if (b.voices !== undefined && !(Array.isArray(b.voices) && b.voices.length <= 10 &&
    b.voices.every((v) => isObj(v) && str(v.text, 200, { min: 1 }) && Number.isInteger(v.count) && v.count >= 0))) {
    e.push('みんなの「わかる」の形が正しくありません');
  }
  const known = new Set(['lead', 'ventPrompt', 'ventPlaceholder', 'reading', 'experiment', 'cta', 'next', 'faq', 'voices']);
  for (const k of Object.keys(b)) if (!known.has(k)) e.push(`本文に知らない項目があります: ${k}`);
  return e;
}

/** 管理画面から送られた記事を確かめる。問題があれば HttpError(400) */
function validate(star, slug, v) {
  const e = [];
  if (!STAR_IDS.has(star)) e.push('星座が正しくありません');
  if (!SLUG_RE.test(slug)) e.push('スラッグは半角の英小文字・数字・ハイフン（48文字まで）');
  if (!isObj(v)) throw new HttpError(400, '記事の形が正しくありません');
  if (!KINDS.has(v.kind)) e.push('種別が正しくありません');
  if (v.no !== undefined && v.no !== null && !(Number.isInteger(v.no) && v.no > 0 && v.no < 100000)) e.push('No は1以上の整数');
  if (!str(v.title, 120, { min: 1 })) e.push('タイトルは1〜120文字');
  if (!strArr(v.tags, 10, 30)) e.push('タグは10個まで（1つ30文字まで）');
  if (!strArr(v.keywords, 50, 30)) e.push('照合キーワードは50個まで（1つ30文字まで）');
  if (!strArr(v.targetKeywords ?? [], 20, 60)) e.push('狙う検索キーワードは20個まで');
  if (v.status !== 'draft' && v.status !== 'published') e.push('状態が正しくありません');
  if (v.publishedAt !== undefined && v.publishedAt !== null && Number.isNaN(Date.parse(v.publishedAt))) e.push('公開日時が正しくありません');
  if (v.status === 'published' && !v.publishedAt) e.push('公開するときは公開日時が必要です');
  if (v.body !== undefined && v.body !== null) e.push(...bodyErrors(v.body));
  if (e.length) throw new HttpError(400, e.join(' / '));
}

/** 保存（追加・更新）。No を省くと、いちばん大きい No の次を付ける */
export async function saveArticle(star, slug, v) {
  validate(star, slug, v);
  const id = `${star}/${slug}`;
  const params = [id, star, slug, v.kind, v.no ?? null, v.title, v.tags, v.keywords, v.targetKeywords ?? [],
    v.body ?? null, v.status, v.publishedAt ?? null];
  try {
    const { rows } = await pool.query(`
      INSERT INTO articles (id, star, slug, kind, no, title, tags, keywords, target_keywords, body, status, published_at)
      VALUES ($1, $2, $3, $4, COALESCE($5, (SELECT COALESCE(max(no), 0) + 1 FROM articles)), $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (id) DO UPDATE SET
        kind = excluded.kind, no = COALESCE($5, articles.no), title = excluded.title, tags = excluded.tags,
        keywords = excluded.keywords, target_keywords = excluded.target_keywords, body = excluded.body,
        status = excluded.status, published_at = excluded.published_at, updated_at = now()
      RETURNING ${COLUMNS}`, params);
    return toArticle(rows[0], { admin: true });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, `No.${v.no} はほかの記事が使っています`);
    throw err;
  }
}

export async function deleteArticle(star, slug) {
  const { rowCount } = await pool.query('DELETE FROM articles WHERE id = $1', [`${star}/${slug}`]);
  return rowCount > 0;
}
