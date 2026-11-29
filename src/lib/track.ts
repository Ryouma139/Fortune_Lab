/**
 * 利用状況の集計（POST /api/events。中身は server/events.mjs）。
 * 送るのは「何が・どれについて・どこから」だけで、誰が送ったかは送らない（Cookie も付けない）。
 * 届かなくても画面には何も起きない（数え漏れになるだけ）。
 */

export type TrackEvent = 'article_view' | 'vent' | 'vent_no_match' | 'quiz_done' | 'pr_click' | 'card_draw';

export function track(event: TrackEvent, key = '', source = ''): void {
  try {
    void fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, key, source }),
      credentials: 'omit', // 匿名 ID の Cookie を付けない
      keepalive: true, // 外部サイトへ移るクリックでも届くように
    }).catch(() => undefined);
  } catch {
    /* 何もしない */
  }
}

/* ---------- 記事の閲覧：同じ端末・同じ日・同じ記事は1回だけ ---------- */

const VIEWED_KEY = 'fortunelab.viewed.v1';

const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function trackArticleView(id: string, source: string): void {
  let viewed: { day: string; ids: string[] } = { day: today(), ids: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(VIEWED_KEY) ?? 'null') as typeof viewed | null;
    if (saved?.day === viewed.day && Array.isArray(saved.ids)) viewed = saved; // 日が変わったら捨てる
  } catch {
    /* 読めなければ今日の分から */
  }
  if (viewed.ids.includes(id)) return;
  viewed.ids.push(id);
  try {
    localStorage.setItem(VIEWED_KEY, JSON.stringify(viewed));
  } catch {
    /* 保存できなくても数える */
  }
  track('article_view', id, source);
}

/* ---------- 記事をどこから開いたか ---------- */

/** 記事へのリンクが置かれている場所 → 「どこから」 */
const PLACES: readonly [selector: string, source: string][] = [
  ['#posts', 'posts'], // トップの新着
  ['#rp-articles', 'vent'], // 吐き出しの結果
  ['#article-root .side', 'related'], // 記事の横の「この星座の記事」
  ['#article-root', 'list'], // 記事一覧
  ['#star-page', 'star'],
  ['#star-index', 'star'],
  ['#self-articles', 'self'],
  ['#quiz-result', 'self'],
  ['#growth-articles', 'growth'],
  ['#seeds-root', 'seeds'],
];

let pendingSource: string | null = null;

/** 記事へのリンクのクリックを見張り、次に開く記事の「どこから」を覚えておく */
export function watchArticleLinks(): void {
  document.addEventListener('click', (e) => {
    const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#article/"]');
    if (!a) return;
    pendingSource = PLACES.find(([sel]) => a.closest(sel))?.[1] ?? 'other';
  }, true);
}

/** 記事を開いたときに呼ぶ。リンクを押さずに来た（URL を直接・戻る・読み込み直し）なら 'direct' */
export function takeArticleSource(): string {
  const s = pendingSource ?? 'direct';
  pendingSource = null;
  return s;
}

/** PR ボタン（data-pr）のクリックを数える */
export function watchPrClicks(): void {
  document.addEventListener('click', (e) => {
    const place = (e.target as Element).closest<HTMLElement>('[data-pr]')?.dataset.pr;
    if (place) track('pr_click', place);
  }, true);
}
