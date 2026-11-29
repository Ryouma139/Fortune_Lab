import type { StarId } from '../types';
import { STARS, getStar } from '../data/stars';
import { isStarId, starIcon } from '../data/icons';
import { byId, esc } from '../lib/dom';
import { loadSeeds } from '../lib/seedStore';

/*
 * 見る（#together）：今月（1日〜今日）に、みんなが残した悩みの種を星座ごとに見せる。
 * データは GET /api/together（server/together.mjs）。星座・人数・種の数・キーワードの数だけで、文章は出さない。
 * 自分が今月残した種の星座は「あなたも」と印を付け、同じ星座で悩んだ人数を伝える。
 */

interface StarRow {
  star: StarId;
  seeds: number;
  people: number;
  prevPeople: number;
  tags: { tag: string; n: number }[];
}

interface Together {
  from: string;
  to: string;
  totals: { seeds: number; people: number };
  stars: StarRow[];
}

const md = (ymd: string): string => {
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}月${d}日`;
};

/** 自分が今月（この端末の暦で）種を残した星座 */
function myStarsThisMonth(): Set<StarId> {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return new Set(loadSeeds().filter((s) => Date.parse(s.at) >= start).map((s) => s.star));
}

function isTogether(v: unknown): v is Together {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.from === 'string' && typeof o.to === 'string' && Array.isArray(o.stars) && typeof o.totals === 'object';
}

function compare(r: StarRow): string {
  if (!r.prevPeople && !r.people) return '';
  if (!r.prevPeople) return '先月の同じ日まではいませんでした';
  const diff = r.people - r.prevPeople;
  return `先月の同じ日まで ${r.prevPeople}人${diff > 0 ? `（${diff}人増）` : diff < 0 ? `（${-diff}人減）` : '（同じ）'}`;
}

function render(data: Together): string {
  const mine = myStarsThisMonth();
  const byStar = new Map(data.stars.filter((r) => isStarId(r.star)).map((r) => [r.star, r]));
  const rows: StarRow[] = STARS.map((s) => byStar.get(s.id) ?? { star: s.id, seeds: 0, people: 0, prevPeople: 0, tags: [] })
    .sort((a, b) => b.people - a.people || getStar(a.star).month - getStar(b.star).month);
  const max = Math.max(1, ...rows.map((r) => r.people));
  const period = `${md(data.from)}〜${md(data.to)}（今日）`;

  // あなたと同じ悩み
  const mineRows = rows.filter((r) => mine.has(r.star));
  const same = mineRows.length
    ? `<ul class="tg-same">${mineRows.map((r) => {
        const s = getStar(r.star);
        const others = Math.max(0, r.people - 1);
        return `<li>${starIcon(s.id)}<span><b>${esc(s.name)}の星座（${esc(s.view)}）</b>で悩んだのは、あなたを含めて <b>${r.people}人</b>。` +
          `${others ? `あなたのほかに${others}人います。` : '今月はまだ、あなたが最初のひとりです。'}</span></li>`;
      }).join('')}</ul>`
    : `<p class="muted">今月は、まだこの端末で種を残していません。<a href="#site">吐き出しノート</a>で「種として記録する」を選ぶと、同じ星座で悩んでいる人の数がここに出ます。</p>`;

  const list = data.totals.people
    ? `<ol class="tg-list" aria-label="星座ごとの人数（多い順）">${rows.map((r) => {
        const s = getStar(r.star);
        const isMine = mine.has(r.star);
        const w = r.people ? Math.max(2, Math.round((r.people / max) * 100)) : 0;
        const tip = `${s.name}の星座：今月 ${r.people}人・種 ${r.seeds}個。${compare(r)}`;
        return `<li class="tg-row${isMine ? ' is-mine' : ''}" title="${esc(tip)}">` +
          `<span class="tg-name">${starIcon(s.id)}<b>${esc(s.name)}</b><small>${esc(s.view)}</small>${isMine ? '<span class="tg-you">あなたも</span>' : ''}</span>` +
          `<span class="tg-bar"><span style="width:${w}%"></span></span>` +
          `<span class="tg-n"><b>${r.people}</b>人</span>` +
          `<span class="tg-meta">${r.tags.map((t) => `<span class="chip">${esc(t.tag)} ${t.n}</span>`).join('')}` +
          `<small>${esc(compare(r))}</small></span></li>`;
      }).join('')}</ol>`
    : `<p class="muted">今月は、まだ種が残されていません。</p>`;

  return `<section class="pg-sec"><h2><span class="mono">01</span>あなたと同じ悩み</h2>${same}</section>` +
    `<section class="pg-sec"><h2><span class="mono">02</span>星座ごとの悩みの種</h2>` +
    `<p class="muted">${esc(period)}に、<b>${data.totals.people}人</b>が<b>${data.totals.seeds}個</b>の種を残しました。人数の多い順に並べています。` +
    `キーワードは、吐き出すときに選ばれた数です。</p>${list}` +
    `<p class="fine muted">「種として記録する」を選んだ人の記録だけを数えています。1人が同じ星座で何度吐き出しても、人数は1人です。書いた文章や、文章から見つかった言葉は表示しません。</p></section>`;
}

let loading: Promise<void> | null = null;

/** 開くたびに最新を読む */
export function renderTogether(): void {
  const root = byId('together-root');
  if (!root.innerHTML) root.innerHTML = '<p class="muted">読み込んでいます…</p>';
  loading ??= (async () => {
    try {
      const res = await fetch('/api/together', { headers: { Accept: 'application/json' } });
      const data: unknown = res.ok ? await res.json() : null;
      root.innerHTML = isTogether(data) ? render(data) : '<p class="muted">いまは読み込めませんでした。少し時間をおいて開き直してください。</p>';
    } catch {
      root.innerHTML = '<p class="muted">いまは読み込めませんでした。通信できる場所で開き直してください。</p>';
    } finally {
      loading = null;
    }
  })();
}
