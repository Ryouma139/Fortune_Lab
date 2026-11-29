// お知らせの帯。公開側の一覧（GET /api/announcements）と、管理画面からの保存・削除。

import { pool } from './db.mjs';
import { HttpError } from './http.mjs';

const COLUMNS = 'id, message, tone, link_label, link_url, starts_at, ends_at, updated_at';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** サイト内（#soudan など）か https のみ。javascript: などは通さない */
const LINK_RE = /^(https:\/\/[^\s"'<>]{1,500}|#[A-Za-z0-9/_-]{0,100})$/;

function toAnnouncement(r) {
  return {
    id: r.id, message: r.message, tone: r.tone,
    ...(r.link_url ? { link: { label: r.link_label, url: r.link_url } } : {}),
    startsAt: new Date(r.starts_at).toISOString(),
    ...(r.ends_at ? { endsAt: new Date(r.ends_at).toISOString() } : {}),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

/** 今出しているもの（新しく始まった順） */
export async function listActive() {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM announcements
    WHERE starts_at <= now() AND (ends_at IS NULL OR ends_at > now()) ORDER BY starts_at DESC LIMIT 3`);
  return rows.map(toAnnouncement);
}

export async function listAllAnnouncements() {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM announcements ORDER BY starts_at DESC`);
  return rows.map(toAnnouncement);
}

function validate(v) {
  const e = [];
  if (typeof v !== 'object' || v === null) throw new HttpError(400, 'お知らせの形が正しくありません');
  if (typeof v.message !== 'string' || oneLine(v.message).length < 1 || oneLine(v.message).length > 200) e.push('お知らせの文は1〜200文字');
  if (v.tone !== 'info' && v.tone !== 'warn') e.push('種類が正しくありません');
  const link = v.link ?? null;
  if (link !== null) {
    if (typeof link.label !== 'string' || link.label.trim().length < 1 || link.label.length > 30) e.push('リンクの文言は1〜30文字');
    if (typeof link.url !== 'string' || !LINK_RE.test(link.url)) e.push('リンク先は https:// で始まる URL か、#soudan のようなサイト内のページ');
  }
  const starts = Date.parse(v.startsAt);
  if (Number.isNaN(starts)) e.push('表示を始める日時が正しくありません');
  if (v.endsAt !== undefined && v.endsAt !== null) {
    const ends = Date.parse(v.endsAt);
    if (Number.isNaN(ends)) e.push('表示を終える日時が正しくありません');
    else if (!Number.isNaN(starts) && ends <= starts) e.push('終える日時は、始める日時より後にしてください');
  }
  if (e.length) throw new HttpError(400, e.join(' / '));
}

/** 帯は1行なので、改行や続いた空白は1つの空白にまとめる */
const oneLine = (t) => t.replace(/\s+/g, ' ').trim();

const params = (v) => [oneLine(v.message), v.tone, v.link?.label.trim() ?? null, v.link?.url ?? null, v.startsAt, v.endsAt ?? null];

export async function createAnnouncement(v) {
  validate(v);
  const { rows } = await pool.query(`INSERT INTO announcements (message, tone, link_label, link_url, starts_at, ends_at)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`, params(v));
  return toAnnouncement(rows[0]);
}

export async function updateAnnouncement(id, v) {
  if (!UUID_RE.test(id)) return null;
  validate(v);
  const { rows } = await pool.query(`UPDATE announcements SET message = $2, tone = $3, link_label = $4, link_url = $5,
    starts_at = $6, ends_at = $7, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [id, ...params(v)]);
  return rows[0] ? toAnnouncement(rows[0]) : null;
}

export async function deleteAnnouncement(id) {
  if (!UUID_RE.test(id)) return false;
  const { rowCount } = await pool.query('DELETE FROM announcements WHERE id = $1', [id]);
  return rowCount > 0;
}
