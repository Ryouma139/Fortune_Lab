/**
 * PR（話して整理する）の行き先。サイト内のすべての PR ボタンがここを使う。
 * アフィリエイトのリンクに替えるときは url だけを書き換える。
 */
export const PR_LINK = {
  url: 'https://coconala.com/categories/3?service_kind=1',
  /** ボタンの文言 */
  label: 'ココナラで電話占いを探す',
  /** ボタンの下の注意書き */
  note: '外部サイト（ココナラ）に移動します。料金は占い師ごとに異なるので、各ページでご確認ください。',
} as const;

/** PR ボタンの置き場所。クリック数の集計に使う（server/events.mjs の PR_PLACES と同じ） */
export type PrPlace = 'top' | 'article' | 'article-side' | 'star' | 'growth' | 'seeds';

/**
 * PR ボタンの HTML。外部サイトなので新しいタブで開き、広告のリンクであることを
 * 検索エンジンに伝える（rel="sponsored"）。
 */
export function prButton(place: PrPlace): string {
  return `<a class="btn brass" href="${PR_LINK.url}" target="_blank" rel="sponsored noopener noreferrer" data-pr="${place}">${PR_LINK.label}</a>`;
}

export function prNote(): string {
  return `<small>${PR_LINK.note}</small>`;
}
