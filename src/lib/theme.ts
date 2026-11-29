/**
 * 画面の色（自動 / 明るい / 暗い）。選んだものは端末に保存する。
 *
 * - 自動：端末の設定（prefers-color-scheme）に合わせる。<html> に data-theme を付けない
 * - 明るい／暗い：<html data-theme="light|dark">。色の値は style.css の :root[data-theme=…]
 *
 * ちらつきを防ぐため、最初の適用は index.html / admin.html の <head> の小さなスクリプトで行う
 * （このファイルと同じキー THEME_KEY を読む）。
 */

export type Theme = 'auto' | 'light' | 'dark';

export const THEME_KEY = 'fortunelab.theme.v1';

const LABELS: Record<Theme, string> = { auto: '自動', light: '明るい', dark: '暗い' };
const ORDER: readonly Theme[] = ['auto', 'light', 'dark'];

const isTheme = (v: unknown): v is Theme => v === 'auto' || v === 'light' || v === 'dark';

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return isTheme(v) ? v : 'auto';
  } catch {
    return 'auto';
  }
}

function apply(theme: Theme): void {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme): void {
  apply(theme);
  try {
    if (theme === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* 保存できなくても、このページの間は切り替わる */
  }
  syncSwitches();
}

/** 切り替えボタンの HTML（[data-theme-switch] の中に入れる） */
function switchHtml(): string {
  const current = getTheme();
  return `<span class="theme-label">画面の色</span>` +
    ORDER.map((t) => `<button type="button" data-theme-set="${t}" aria-pressed="${t === current}">${LABELS[t]}</button>`).join('');
}

function syncSwitches(): void {
  const current = getTheme();
  document.querySelectorAll<HTMLButtonElement>('[data-theme-set]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.themeSet === current));
  });
}

/** ページ内の [data-theme-switch] に切り替えボタンを置く */
export function initThemeSwitches(): void {
  apply(getTheme());
  document.querySelectorAll<HTMLElement>('[data-theme-switch]').forEach((el) => {
    el.classList.add('theme-switch');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', '画面の色');
    el.innerHTML = switchHtml();
    el.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-theme-set]')?.dataset.themeSet;
      if (isTheme(t)) setTheme(t);
    });
  });
  // ほかのタブで変えたときも合わせる
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) {
      apply(getTheme());
      syncSwitches();
    }
  });
}
