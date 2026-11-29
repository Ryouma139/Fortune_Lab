import { byId, esc } from '../lib/dom';

/**
 * お知らせの帯（サイトのいちばん上）。管理画面で書き、GET /api/announcements で読む。
 * 前回の内容を端末に控えておき、まずそれで描いてから最新を読む（表示のガタつきを減らす）。
 * 「×」で閉じたものは、このページを開いている間だけ出さない（サイト内の移動中は閉じたまま）。
 * 読み込み直したり、次に開いたりすると、また出る（閉じたことは端末に保存しない）。
 */

interface Announcement {
  id: string;
  message: string;
  tone: 'info' | 'warn';
  link?: { label: string; url: string };
  startsAt: string;
  endsAt?: string;
  updatedAt: string;
}

const CACHE_KEY = 'fortunelab.announcements.v1';
/** このページを開いている間に閉じたもの */
const dismissed = new Set<string>();

let list: Announcement[] = [];

const read = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, v: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* 控えられなくても表示はできる */
  }
};

/** 閉じたものの印（内容を書き直すと updatedAt が変わり、閉じていても出る） */
const dismissKey = (a: Announcement): string => `${a.id}@${a.updatedAt}`;

function isAnnouncement(v: unknown): v is Announcement {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.message === 'string' && (o.tone === 'info' || o.tone === 'warn') &&
    typeof o.startsAt === 'string' && typeof o.updatedAt === 'string';
}

/** リンク先はサイト内（#…）か https のみ（サーバーでも確かめている） */
function linkHtml(a: Announcement): string {
  const l = a.link;
  if (!l || !/^(https:\/\/|#)/.test(l.url)) return '';
  const external = l.url.startsWith('https://');
  return ` <a href="${esc(l.url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${esc(l.label)}</a>`;
}

function render(): void {
  const el = byId('announce');
  const now = Date.now();
  const shown = list.filter((a) =>
    Date.parse(a.startsAt) <= now && (!a.endsAt || Date.parse(a.endsAt) > now) && !dismissed.has(dismissKey(a)));
  el.hidden = shown.length === 0;
  el.innerHTML = shown.map((a) =>
    `<div class="announce is-${a.tone}"><div class="wrap">` +
    `<p><span class="mono">${a.tone === 'warn' ? '大切なお知らせ' : 'お知らせ'}</span>${esc(a.message)}${linkHtml(a)}</p>` +
    `<button type="button" class="announce-close" data-dismiss="${esc(dismissKey(a))}" aria-label="このお知らせを閉じる">×</button>` +
    `</div></div>`).join('');
}

async function refresh(): Promise<void> {
  try {
    const res = await fetch('/api/announcements', { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const data = (await res.json()) as { announcements?: unknown };
    if (!Array.isArray(data.announcements)) return;
    list = data.announcements.filter(isAnnouncement);
    write(CACHE_KEY, list);
    render();
  } catch {
    /* 届かなければ控えのまま */
  }
}

export function initAnnouncements(): void {
  const el = byId('announce');
  try {
    localStorage.removeItem('fortunelab.dismissed.v1'); // 以前は閉じた印を端末に保存していた。その残りを消す
  } catch {
    /* 何もしない */
  }
  const cached = read<unknown>(CACHE_KEY, []);
  list = Array.isArray(cached) ? cached.filter(isAnnouncement) : [];
  render();
  void refresh();

  el.addEventListener('click', (e) => {
    const key = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-dismiss]')?.dataset.dismiss;
    if (!key) return;
    dismissed.add(key);
    render();
  });
}
