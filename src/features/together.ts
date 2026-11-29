import type { StarId } from '../types';
import { STARS, getStar } from '../data/stars';
import { isStarId, starIcon } from '../data/icons';
import { byId, esc } from '../lib/dom';
import { loadSeeds } from '../lib/seedStore';

/*
 * 見る（#together）：月ごとに、みんなが残した悩みの種を星座ごとに見せる。
 * データは GET /api/together?month=YYYY-MM（server/together.mjs）。星座・人数・種の数・キーワードの数だけで、文章は出さない。
 * 今月は途中経過、終わった月は確定した数。自分が種を残した星座には「あなたも」と印を付ける。
 */

interface StarRow {
  star: StarId;
  seeds: number;
  people: number;
  prevPeople: number;
  tags: { tag: string; n: number }[];
}

interface Together {
  month: string; // 'YYYY-MM'
  months: string[]; // 見られる月（新しい順。先頭が今月）
  from: string;
  to: string;
  final: boolean; // 終わった月（確定）
  compare: 'sameDayLastMonth' | 'previousMonth';
  totals: { seeds: number; people: number };
  stars: StarRow[];
}

let selected: string | null = null; // 選んでいる月。null は今月

const md = (ymd: string): string => {
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}月${d}日`;
};
const ym = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return `${y}年${m}月`;
};

/** 月の選択肢の名前：今月・先月・それより前は「2026年9月」 */
function monthLabel(month: string, months: readonly string[]): string {
  const [cy = 0, cm = 0] = (months[0] ?? '').split('-').map(Number);
  const prev = cm === 1 ? `${cy - 1}-12` : `${cy}-${String(cm - 1).padStart(2, '0')}`;
  if (month === months[0]) return '今月';
  if (month === prev) return '先月';
  return ym(month);
}

/** 自分がその月に（この端末の暦で）種を残した星座 */
function myStarsIn(month: string): Set<StarId> {
  const [y = 0, m = 1] = month.split('-').map(Number);
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m, 1).getTime();
  return new Set(loadSeeds().filter((s) => {
    const t = Date.parse(s.at);
    return t >= start && t < end;
  }).map((s) => s.star));
}

function isTogether(v: unknown): v is Together {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.month === 'string' && Array.isArray(o.months) && typeof o.from === 'string' && typeof o.to === 'string' &&
    Array.isArray(o.stars) && typeof o.totals === 'object';
}

function compareText(r: StarRow, data: Together): string {
  const what = data.compare === 'sameDayLastMonth' ? '先月の同じ日まで' : '前の月';
  if (!r.prevPeople && !r.people) return '';
  if (!r.prevPeople) return `${what}はいませんでした`;
  const diff = r.people - r.prevPeople;
  return `${what} ${r.prevPeople}人${diff > 0 ? `（${diff}人増）` : diff < 0 ? `（${-diff}人減）` : '（同じ）'}`;
}

function render(data: Together): string {
  const isCurrent = !data.final;
  const name = isCurrent ? '今月' : ym(data.month);
  const mine = myStarsIn(data.month);
  const byStar = new Map(data.stars.filter((r) => isStarId(r.star)).map((r) => [r.star, r]));
  const rows: StarRow[] = STARS.map((s) => byStar.get(s.id) ?? { star: s.id, seeds: 0, people: 0, prevPeople: 0, tags: [] })
    .sort((a, b) => b.people - a.people || getStar(a.star).month - getStar(b.star).month);
  const max = Math.max(1, ...rows.map((r) => r.people));
  const period = isCurrent ? `${md(data.from)}〜${md(data.to)}（今日）` : `${ym(data.month)}（確定）`;

  const tabs = data.months.length > 1
    ? `<div class="tg-months" role="group" aria-label="見る月">${data.months.map((m) =>
        `<button type="button" data-month="${esc(m)}" aria-pressed="${m === data.month}">${esc(monthLabel(m, data.months))}</button>`).join('')}</div>`
    : '';

  // あなたと同じ悩み
  const mineRows = rows.filter((r) => mine.has(r.star));
  const same = mineRows.length
    ? `<ul class="tg-same">${mineRows.map((r) => {
        const s = getStar(r.star);
        const others = Math.max(0, r.people - 1);
        return `<li>${starIcon(s.id)}<span>${isCurrent ? '' : `${esc(ym(data.month))}に`}<b>${esc(s.name)}の星座（${esc(s.view)}）</b>で悩んだのは、あなたを含めて <b>${r.people}人</b>。` +
          `${others ? `あなたのほかに${others}人${isCurrent ? 'います' : 'いました'}。` : `${isCurrent ? '今月はまだ、' : ''}あなたが最初のひとりです。`}</span></li>`;
      }).join('')}</ul>`
    : `<p class="muted">${isCurrent
      ? `今月は、まだこの端末で種を残していません。<a href="#site">吐き出しノート</a>で「種として記録する」を選ぶと、同じ星座で悩んでいる人の数がここに出ます。`
      : `${esc(ym(data.month))}は、この端末で種を残していません。`}</p>`;

  const list = data.totals.people
    ? `<ol class="tg-list" aria-label="星座ごとの人数（多い順）">${rows.map((r) => {
        const s = getStar(r.star);
        const isMine = mine.has(r.star);
        const w = r.people ? Math.max(2, Math.round((r.people / max) * 100)) : 0;
        const tip = `${s.name}の星座：${name} ${r.people}人・種 ${r.seeds}個。${compareText(r, data)}`;
        return `<li class="tg-row${isMine ? ' is-mine' : ''}" title="${esc(tip)}">` +
          `<span class="tg-name">${starIcon(s.id)}<b>${esc(s.name)}</b><small>${esc(s.view)}</small>${isMine ? '<span class="tg-you">あなたも</span>' : ''}</span>` +
          `<span class="tg-bar"><span style="width:${w}%"></span></span>` +
          `<span class="tg-n"><b>${r.people}</b>人</span>` +
          `<span class="tg-meta">${r.tags.map((t) => `<span class="chip">${esc(t.tag)} ${t.n}</span>`).join('')}` +
          `<small>${esc(compareText(r, data))}</small></span></li>`;
      }).join('')}</ol>`
    : `<p class="muted">${esc(name)}は、まだ種が残されていません。</p>`;

  return tabs +
    `<section class="pg-sec"><h2><span class="mono">01</span>あなたと同じ悩み</h2>${same}</section>` +
    `<section class="pg-sec"><h2><span class="mono">02</span>星座ごとの悩みの種</h2>` +
    `<p class="muted">${esc(period)}に、<b>${data.totals.people}人</b>が<b>${data.totals.seeds}個</b>の種を残しました。人数の多い順に並べています。` +
    `キーワードは、吐き出すときに選ばれた数です。${isCurrent ? '' : '終わった月の数は確定していて、後から変わりません。'}</p>${list}` +
    `<p class="fine muted">「種として記録する」を選んだ人の記録だけを数えています。1人が同じ星座で何度吐き出しても、人数は1人です。書いた文章や、文章から見つかった言葉は表示しません。</p></section>`;
}

let bound = false;
let requestNo = 0;

/** 開くたびに、選んでいる月の最新を読む */
export function renderTogether(): void {
  const root = byId('together-root');
  if (!bound) {
    bound = true;
    root.addEventListener('click', (e) => {
      const m = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-month]')?.dataset.month;
      if (!m) return;
      selected = m;
      renderTogether();
    });
  }
  if (!root.innerHTML) root.innerHTML = '<p class="muted">読み込んでいます…</p>';
  const no = ++requestNo; // 月を続けて押したとき、古い結果で上書きしない
  void (async () => {
    let html: string;
    try {
      const res = await fetch(`/api/together${selected ? `?month=${encodeURIComponent(selected)}` : ''}`, { headers: { Accept: 'application/json' } });
      const data: unknown = res.ok ? await res.json() : null;
      html = isTogether(data) ? render(data) : '<p class="muted">いまは読み込めませんでした。少し時間をおいて開き直してください。</p>';
    } catch {
      html = '<p class="muted">いまは読み込めませんでした。通信できる場所で開き直してください。</p>';
    }
    if (no === requestNo) root.innerHTML = html;
  })();
}
