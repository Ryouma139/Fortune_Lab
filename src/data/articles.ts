import type { Article, ArticleKind, StarId } from '../types';
import { isStarId } from './icons';

/**
 * 記事レジストリ。記事は管理画面（/admin.html）で書き、DB に保存する。
 * 公開中の記事を API（GET /api/articles）から読み、端末にも控えておく。
 *
 * 起動の流れ（src/main.ts）
 *   1. 端末の控えがあれば、まずそれで描く（すぐ表示できる）
 *   2. API から最新を読み、変わっていたら描き直す
 *   控えがない初回は、API の結果を待ってから描く。
 *
 * ARTICLES は差し替わるので、ほかのファイルでは import した値をそのつど読むこと（値を変数に写し取らない）。
 */

const CACHE_KEY = 'fortunelab.articles.v1';

/** 公開から何日のあいだ「新着」として目立たせるか */
export const NEW_DAYS = 7;

/** 新しい順（LAB NOTE の通し番号の大きい順） */
export let ARTICLES: readonly Article[] = [];
let BY_ID = new Map<string, Article>();

function setArticles(list: readonly Article[]): void {
  ARTICLES = [...list].sort((x, y) => y.no - x.no);
  BY_ID = new Map(ARTICLES.map((a) => [a.id, a]));
}

const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** API や控えから来た値を確かめる（形が違うものは捨てる） */
function isArticle(v: unknown): v is Article {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.slug === 'string' && isStarId(o.star as string) &&
    o.id === `${String(o.star)}/${o.slug}` &&
    (o.kind === 'worry' || o.kind === 'self' || o.kind === 'growth') &&
    typeof o.no === 'number' && typeof o.title === 'string' && isStrArray(o.tags) && isStrArray(o.keywords) &&
    (o.body === undefined || (typeof o.body === 'object' && o.body !== null));
}

function parseList(v: unknown): Article[] | null {
  return Array.isArray(v) ? v.filter(isArticle) : null;
}

/** 端末の控えを読む。控えがあれば true */
export function loadCachedArticles(): boolean {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const list = raw ? parseList(JSON.parse(raw)) : null;
    if (!list) return false;
    setArticles(list);
    return true;
  } catch {
    return false;
  }
}

/**
 * API から最新を読む。中身が変わったら true（描き直しが要る）。
 * 届かないときは false で、手元の記事をそのまま使う。
 */
export async function refreshArticles(timeoutMs = 8000): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch('/api/articles', { headers: { Accept: 'application/json' }, signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const list = parseList(((await res.json()) as { articles?: unknown }).articles);
    if (!list) return false;
    const json = JSON.stringify(list);
    if (json === JSON.stringify(ARTICLES)) return false;
    setArticles(list);
    try {
      localStorage.setItem(CACHE_KEY, json);
    } catch {
      /* 控えを置けなくても表示はできる */
    }
    return true;
  } catch {
    return false;
  }
}

export function getArticle(id: string): Article | undefined {
  return BY_ID.get(id);
}

export function getArticleIn(star: StarId, slug: string): Article | undefined {
  return BY_ID.get(`${star}/${slug}`);
}

export function articleHref(a: Article): string {
  return `#article/${a.id}`;
}

export function isPublished(a: Article): boolean {
  return a.body !== undefined;
}

/** 公開から NEW_DAYS 日以内の記事（本文があるものだけ） */
export function isNew(a: Article, now = Date.now()): boolean {
  if (!a.publishedAt || !isPublished(a)) return false;
  const t = Date.parse(a.publishedAt);
  return now - t >= 0 && now - t < NEW_DAYS * 86_400_000;
}

export function articleNo(a: Article): string {
  return `No.${String(a.no).padStart(3, '0')}`;
}

/** 公開済みを先に、それぞれ新しい順 */
export function articlesOf(star: StarId): Article[] {
  return ARTICLES.filter((a) => a.star === star)
    .sort((x, y) => Number(isPublished(y)) - Number(isPublished(x)) || y.no - x.no);
}

/** 種別ごと。公開済みを先に、それぞれ新しい順 */
export function articlesByKind(kind: ArticleKind): Article[] {
  return ARTICLES.filter((a) => a.kind === kind)
    .sort((x, y) => Number(isPublished(y)) - Number(isPublished(x)) || y.no - x.no);
}

export const KIND_LABEL: Record<ArticleKind, string> = { worry: '悩み×星座', self: '知る', growth: '変わる' };
