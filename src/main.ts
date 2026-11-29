import './style.css';
import { hydrateIcons } from './data/icons';
import { loadCachedArticles, refreshArticles } from './data/articles';
import { PR_LINK } from './data/pr';
import { bindJumpLinks, bindNotesToggle } from './lib/dom';
import { initRouter, parseHash } from './features/router';
import { initVentNote } from './features/ventNote';
import { initTonightCards } from './features/tonightCards';
import { initStarGrid } from './features/starGrid';
import { renderBlueprintTable, renderPosts } from './features/listings';
import { initStarPages, renderStarIndex, renderStarPage } from './features/starPages';
import { initSeeds, renderSeeds } from './features/seeds';
import { initArticleView, renderArticleView } from './features/articlePage';
import { initSelfPage, renderSelfArticles, renderSelfPage } from './features/selfPage';
import { initGrowthPage, renderGrowthArticles, renderGrowthPage } from './features/growthPage';
import { renderFooterLinks, renderInfoPage } from './features/infoPage';
import { initSync } from './features/sync';
import { renderTogether } from './features/together';
import { initAnnouncements } from './features/announce';
import { initThemeSwitches } from './lib/theme';
import { takeArticleSource, trackArticleView, watchArticleLinks, watchPrClicks } from './lib/track';
import { getArticle } from './data/articles';

function start(): void {
  hydrateIcons();
  renderFooterLinks();
  initThemeSwitches();
  initAnnouncements();
  watchArticleLinks();
  watchPrClicks();

  // index.html に直接書いた PR ボタンも、行き先を src/data/pr.ts にそろえる
  document.querySelectorAll<HTMLAnchorElement>('[data-pr-link]').forEach((a) => {
    a.href = PR_LINK.url;
    a.textContent = PR_LINK.label;
  });
  document.querySelectorAll<HTMLElement>('[data-pr-note]').forEach((p) => {
    p.textContent = PR_LINK.note;
  });

  // トップ
  initVentNote();
  initTonightCards();
  initStarGrid();
  renderPosts();

  // 星座ページ（#pillar 一覧、#pillar/<id> 各星座。中身は src/stars/<id>/）
  initStarPages();
  bindNotesToggle('inotes', 'v-pillar');

  // 記事（#article 一覧、#article/<id> 各記事。記事は管理画面 /admin.html で書く）
  initArticleView();

  // 設計書
  renderBlueprintTable();
  bindJumpLinks('jump');

  // 知る（#self）・変わる（#growth）
  initSelfPage();
  initGrowthPage();

  // 種の記録（#seeds）
  initSeeds();

  initRouter({
    onStar: renderStarPage,
    onSeeds: renderSeeds,
    onArticle: (id) => {
      renderArticleView(id);
      // 集計：記事を開いた回数（同じ端末・同じ日・同じ記事は1回）
      const source = takeArticleSource();
      if (id && getArticle(id)) trackArticleView(id, source);
    },
    onSelf: renderSelfPage,
    onGrowth: renderGrowthPage,
    onTogether: renderTogether,
    onInfo: renderInfoPage,
  });

  // 端末の記録をサーバーの DB とそろえる。サーバーから取り込んだものがあれば今のページを描き直す
  initSync(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
}

/**
 * 記事が新しくなったときに、記事を並べている部分だけ描き直す。
 * 記事本文や星座ページは、書きかけの吐き出し欄を消さないよう、次に開いたときに新しくなる。
 */
function rerenderArticleLists(): void {
  renderPosts();
  renderStarIndex();
  renderSelfArticles();
  renderGrowthArticles();
  const route = parseHash(location.hash);
  if (route.view === 'article' && !route.id) renderArticleView();
  if (route.view === 'seeds') renderSeeds();
}

async function boot(): Promise<void> {
  // 端末に控えがあればすぐ描き、裏で最新を読む。初回は最新を待ってから描く
  const cached = loadCachedArticles();
  const fresh = cached ? false : await refreshArticles(4000);
  start();
  // 控えがあったとき・初回に間に合わなかったとき（DB の起き上がり待ちなど）は、もう一度読む
  if (!fresh && (await refreshArticles(15000))) rerenderArticleLists();
}

void boot();
