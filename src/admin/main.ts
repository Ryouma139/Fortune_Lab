import '../style.css';
import './admin.css';
import type { ArticleBody, ArticleKind, StarId } from '../types';
import { STARS, getStar } from '../data/stars';
import { isStarId, starIcon } from '../data/icons';
import { NEW_DAYS, KIND_LABEL } from '../data/articles';
import { byId, esc } from '../lib/dom';
import { initThemeSwitches } from '../lib/theme';

/*
 * 記事の管理画面（/admin.html）。管理者だけがログインして、記事を書く・公開する・予約する。
 * API は server/admin.mjs（/api/admin/*）。
 */

interface AdminArticle {
  id: string;
  star: StarId;
  slug: string;
  kind: ArticleKind;
  no: number;
  title: string;
  tags: string[];
  keywords: string[];
  targetKeywords?: string[];
  updated: string;
  publishedAt?: string;
  body?: ArticleBody;
  status: 'draft' | 'published';
}

const root = byId('ad-root');
let articles: AdminArticle[] = [];
let dirty = false;

/* ---------- API ---------- */

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // 操作の途中でログインが切れたとき（最初の確認 /me とログインそのものは除く）
  if (res.status === 401 && path !== '/api/admin/login' && path !== '/api/admin/me') {
    showLogin('ログインの期限が切れました。もう一度ログインしてください。');
    throw new ApiError(401, 'ログインしてください');
  }
  const data = res.status === 204 ? null : ((await res.json().catch(() => null)) as { error?: string } | null);
  if (!res.ok) {
    const msg = res.status === 429
      ? `操作が多すぎます。${res.headers.get('Retry-After') ?? 'しばらく'}秒ほど待ってから試してください。`
      : data?.error ?? `エラーが起きました（${res.status}）`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

/* ---------- 表示の小物 ---------- */

const fmt = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });

type State = 'draft' | 'scheduled' | 'new' | 'live' | 'pending';

function stateOf(a: AdminArticle, now = Date.now()): State {
  if (a.status === 'draft') return 'draft';
  const t = a.publishedAt ? Date.parse(a.publishedAt) : 0;
  if (t > now) return 'scheduled';
  if (!a.body) return 'pending';
  return now - t < NEW_DAYS * 86_400_000 ? 'new' : 'live';
}

const STATE_LABEL: Record<State, string> = {
  draft: '下書き', scheduled: '予約', new: '公開中・NEW', live: '公開中', pending: '公開中・準備中',
};

/** ISO → <input type="datetime-local"> の値（この端末の時刻） */
function toLocalInput(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 「、」「,」改行で区切った文字 → 配列 */
const splitList = (v: string): string[] => v.split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean);
const lines = (v: string): string[] => v.split('\n').map((x) => x.trim()).filter(Boolean);

function message(text: string, kind: 'ok' | 'error' = 'ok'): string {
  return `<p class="ad-msg ${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${esc(text)}</p>`;
}

/* ---------- ログイン ---------- */

function showLogin(note = ''): void {
  byId('ad-nav').hidden = true;
  dirty = false;
  root.innerHTML =
    `<form class="ad-card ad-login" id="login">` +
    `<h1>管理者ログイン</h1>` +
    (note ? message(note, 'error') : '') +
    `<label>パスワード<input type="password" id="login-pw" autocomplete="current-password" required></label>` +
    `<div id="login-msg"></div>` +
    `<button type="submit" class="btn">ログイン</button></form>`;
  const form = byId<HTMLFormElement>('login');
  byId<HTMLInputElement>('login-pw').focus();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const pw = byId<HTMLInputElement>('login-pw').value;
    void (async () => {
      try {
        await api('POST', '/api/admin/login', { password: pw });
        await showList();
      } catch (err) {
        byId('login-msg').innerHTML = message((err as Error).message, 'error');
      }
    })();
  });
}

/* ---------- 一覧 ---------- */

async function showList(flash = ''): Promise<void> {
  byId('ad-nav').hidden = false;
  dirty = false;
  root.innerHTML = '<p class="ad-muted">読み込んでいます…</p>';
  articles = (await api<{ articles: AdminArticle[] }>('GET', '/api/admin/articles')).articles;
  const now = Date.now();
  const count = (s: State): number => articles.filter((a) => stateOf(a, now) === s).length;

  root.innerHTML =
    (flash ? message(flash) : '') +
    `<div class="ad-bar"><h1>記事 <span class="ad-muted">${articles.length}本</span></h1>` +
    `<button type="button" class="btn" id="new-article">新しい記事を書く</button></div>` +
    `<p class="ad-muted">公開中 ${count('live') + count('new') + count('pending')} ／ NEW ${count('new')} ／ 予約 ${count('scheduled')} ／ 下書き ${count('draft')}。` +
    `公開から${NEW_DAYS}日の記事は、サイトの新着と記事一覧で目立つ色になります。</p>` +
    `<table class="ad-table"><thead><tr><th>No</th><th>星座</th><th>タイトル</th><th>種別</th><th>状態</th><th>公開日時</th><th>更新日</th></tr></thead><tbody>` +
    articles.map((a) => {
      const st = stateOf(a, now);
      return `<tr data-edit="${esc(a.id)}" tabindex="0">` +
        `<td class="mono">${String(a.no).padStart(3, '0')}</td>` +
        `<td>${starIcon(a.star)}${esc(getStar(a.star).name)}</td>` +
        `<td class="ad-title">${esc(a.title)}</td>` +
        `<td>${esc(KIND_LABEL[a.kind])}</td>` +
        `<td><span class="ad-state ${st}">${STATE_LABEL[st]}</span></td>` +
        `<td>${a.publishedAt ? esc(fmt.format(new Date(a.publishedAt))) : '—'}</td>` +
        `<td>${esc(a.updated)}</td></tr>`;
    }).join('') +
    `</tbody></table>`;

  byId('new-article').addEventListener('click', () => showEditor(null));
  const open = (el: Element | null): void => {
    const id = el?.closest<HTMLElement>('[data-edit]')?.dataset.edit;
    const a = articles.find((x) => x.id === id);
    if (a) showEditor(a);
  };
  root.querySelector('tbody')?.addEventListener('click', (e) => open(e.target as Element));
  root.querySelector('tbody')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') open(e.target as Element);
  });
}

/* ---------- 編集 ---------- */

function faqRow(q = '', a = ''): string {
  return `<div class="ad-faq"><label>質問<input type="text" class="faq-q" maxlength="200" value="${esc(q)}"></label>` +
    `<label>答え<textarea class="faq-a" rows="3" maxlength="3000">${esc(a)}</textarea></label>` +
    `<button type="button" class="ad-link danger" data-faq-remove>この質問を消す</button></div>`;
}

function field(label: string, html: string, hint = ''): string {
  return `<label class="ad-field"><span>${label}</span>${html}${hint ? `<small>${hint}</small>` : ''}</label>`;
}

function showEditor(a: AdminArticle | null): void {
  dirty = false;
  const isNewArticle = a === null;
  const b = a?.body;
  const nextNo = Math.max(0, ...articles.map((x) => x.no)) + 1;
  const val = (v: string | undefined): string => esc(v ?? '');

  root.innerHTML =
    `<p><button type="button" class="ad-link" id="back">← 記事の一覧に戻る</button></p>` +
    `<form class="ad-card ad-form" id="editor" novalidate>` +
    `<h1>${isNewArticle ? '新しい記事' : `記事を編集 <span class="ad-muted">No.${String(a.no).padStart(3, '0')}</span>`}</h1>` +
    (a && stateOf(a) !== 'draft' && stateOf(a) !== 'scheduled'
      ? `<p><a href="/#article/${esc(a.id)}" target="_blank" rel="noopener">サイトで見る</a></p>` : '') +

    `<fieldset><legend>基本</legend>` +
    `<div class="ad-cols">` +
    field('星座', `<select id="f-star"${isNewArticle ? '' : ' disabled'}>${STARS.map((s) =>
      `<option value="${s.id}"${a?.star === s.id ? ' selected' : ''}>${esc(s.name)}の星座（${esc(s.view)}）</option>`).join('')}</select>`,
      isNewArticle ? '' : '作った後は変えられません（URL が変わるため）') +
    field('スラッグ（URL）', `<input type="text" id="f-slug" pattern="[a-z0-9][a-z0-9-]*" maxlength="48" value="${val(a?.slug)}"${isNewArticle ? ' required' : ' disabled'}>`,
      '半角の英小文字・数字・ハイフン。例: tired-night') +
    field('種別', `<select id="f-kind">${(Object.keys(KIND_LABEL) as ArticleKind[]).map((k) =>
      `<option value="${k}"${(a?.kind ?? 'worry') === k ? ' selected' : ''}>${esc(KIND_LABEL[k])}</option>`).join('')}</select>`) +
    field('No（通し番号）', `<input type="number" id="f-no" min="1" value="${a?.no ?? ''}" placeholder="${nextNo}">`,
      isNewArticle ? `空なら自動（${nextNo}）` : '') +
    `</div>` +
    field('タイトル', `<input type="text" id="f-title" maxlength="120" required value="${val(a?.title)}">`, '【〇の星座】は自動で付くので書かない') +
    field('タグ', `<input type="text" id="f-tags" value="${val(a?.tags.join('、'))}">`, '「、」区切り。表示用のチップ') +
    field('照合キーワード', `<input type="text" id="f-keywords" value="${val(a?.keywords.join('、'))}">`, '「、」区切り。吐き出しの文章にこの語があると関連記事に出る') +
    field('狙う検索キーワード', `<input type="text" id="f-target" value="${val(a?.targetKeywords?.join('、'))}">`, '「、」区切り。自分用のメモで、サイトには出ません') +
    `</fieldset>` +

    `<fieldset><legend>公開</legend>` +
    `<div class="ad-cols">` +
    field('状態', `<select id="f-status"><option value="draft"${a?.status !== 'published' ? ' selected' : ''}>下書き（サイトに出さない）</option>` +
      `<option value="published"${a?.status === 'published' ? ' selected' : ''}>公開する</option></select>`) +
    field('公開日時', `<input type="datetime-local" id="f-published" value="${toLocalInput(a?.publishedAt)}">`,
      `未来にすると予約公開。公開から${NEW_DAYS}日は NEW になる`) +
    `</div><p class="ad-muted" id="f-state-note"></p>` +
    `</fieldset>` +

    `<fieldset><legend>本文</legend>` +
    `<label class="ad-check"><input type="checkbox" id="f-hasbody"${b ? ' checked' : ''}> 本文を書く（書かないと、一覧には出るが「準備中」になる）</label>` +
    `<div id="f-body"${b ? '' : ' hidden'}>` +
    field('リード', `<textarea id="b-lead" rows="5" maxlength="4000">${val(b?.lead)}</textarea>`, '悩みの場面 →「あって当然」の一文 → 吐き出しへ誘う') +
    `<div class="ad-cols">` +
    field('吐き出しの問いかけ', `<input type="text" id="b-vent" maxlength="300" value="${val(b?.ventPrompt)}">`) +
    field('吐き出し欄の例文', `<input type="text" id="b-ventph" maxlength="300" value="${val(b?.ventPlaceholder)}">`, '任意') +
    `</div>` +
    field('星座の声', `<textarea id="b-fortune" rows="2" maxlength="1000">${val(b?.reading?.fortune)}</textarea>`, '任意。空なら星座の既定の文') +
    field('思考のクセ', `<textarea id="b-habit" rows="2" maxlength="1000">${val(b?.reading?.habit)}</textarea>`, '任意。空なら星座の既定の文') +
    field('今日の実験（行動）', `<input type="text" id="b-exp-action" maxlength="200" value="${val(b?.experiment.action)}">`) +
    field('今日の実験（説明）', `<textarea id="b-exp-detail" rows="3" maxlength="3000">${val(b?.experiment.detail)}</textarea>`) +
    field('話して整理の見出し', `<input type="text" id="b-cta-h" maxlength="100" value="${val(b?.cta?.heading)}">`, '任意。空なら既定の文') +
    field('話して整理の項目', `<textarea id="b-cta-p" rows="3">${val(b?.cta?.points.join('\n'))}</textarea>`, '1行に1つ') +
    `<div class="ad-field"><span>次に読む星座</span><div class="ad-stars">${STARS.map((s) =>
      `<label><input type="checkbox" class="b-next" value="${s.id}"${b?.next?.includes(s.id) ? ' checked' : ''}>${esc(s.name)}</label>`).join('')}</div></div>` +
    `<div class="ad-field"><span>よくある質問</span><div id="b-faq">${(b?.faq ?? []).map((f) => faqRow(f.q, f.a)).join('')}</div>` +
    `<button type="button" class="ad-link" id="faq-add">＋ 質問を足す</button></div>` +
    `</div></fieldset>` +

    `<div id="f-msg"></div>` +
    `<div class="ad-actions"><button type="submit" class="btn">保存する</button>` +
    (isNewArticle ? '' : `<button type="button" class="ad-link danger" id="delete">この記事を消す</button>`) +
    `</div></form>`;

  const form = byId<HTMLFormElement>('editor');
  const status = byId<HTMLSelectElement>('f-status');
  const published = byId<HTMLInputElement>('f-published');
  const stateNote = byId('f-state-note');
  const updateNote = (): void => {
    const t = Date.parse(published.value);
    if (status.value === 'draft') stateNote.textContent = '保存しても、サイトには出ません。';
    else if (t > Date.now()) stateNote.textContent = `${fmt.format(new Date(t))} にサイトに出ます（予約）。`;
    else stateNote.textContent = '保存すると、すぐサイトに出ます。';
  };
  updateNote();
  for (const ev of ['change', 'input']) {
    status.addEventListener(ev, updateNote);
    published.addEventListener(ev, updateNote);
  }

  byId<HTMLInputElement>('f-hasbody').addEventListener('change', (e) => {
    byId('f-body').hidden = !(e.target as HTMLInputElement).checked;
  });
  byId('faq-add').addEventListener('click', () => {
    byId('b-faq').insertAdjacentHTML('beforeend', faqRow());
    dirty = true;
  });
  form.addEventListener('click', (e) => {
    const rm = (e.target as Element).closest('[data-faq-remove]');
    if (rm) {
      rm.closest('.ad-faq')?.remove();
      dirty = true;
    }
  });
  form.addEventListener('input', () => { dirty = true; });
  byId('back').addEventListener('click', () => {
    if (!dirty || window.confirm('保存していない変更があります。一覧に戻りますか？')) void showList();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void save(a);
  });
  if (!isNewArticle) {
    byId('delete').addEventListener('click', () => {
      if (!window.confirm(`「${a.title}」を消しますか？元に戻せません。`)) return;
      void (async () => {
        try {
          await api('DELETE', `/api/admin/articles/${a.star}/${a.slug}`);
          await showList(`「${a.title}」を消しました。`);
        } catch (err) {
          byId('f-msg').innerHTML = message((err as Error).message, 'error');
        }
      })();
    });
  }
}

/** フォームの値 → API に送る形 */
function readForm(a: AdminArticle | null): { star: string; slug: string; payload: Record<string, unknown> } {
  const v = (id: string): string => byId<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id).value.trim();
  const star = a?.star ?? v('f-star');
  const slug = a?.slug ?? v('f-slug');
  const noText = v('f-no');
  const publishedAt = v('f-published') ? new Date(v('f-published')).toISOString() : null;

  let body: ArticleBody | null = null;
  if (byId<HTMLInputElement>('f-hasbody').checked) {
    const fortune = v('b-fortune');
    const habit = v('b-habit');
    const ctaHeading = v('b-cta-h');
    const next = [...root.querySelectorAll<HTMLInputElement>('.b-next:checked')].map((x) => x.value).filter(isStarId);
    const faq = [...root.querySelectorAll<HTMLElement>('.ad-faq')]
      .map((row) => ({
        q: row.querySelector<HTMLInputElement>('.faq-q')?.value.trim() ?? '',
        a: row.querySelector<HTMLTextAreaElement>('.faq-a')?.value.trim() ?? '',
      }))
      .filter((f) => f.q || f.a);
    body = {
      lead: v('b-lead'),
      ventPrompt: v('b-vent'),
      ...(v('b-ventph') ? { ventPlaceholder: v('b-ventph') } : {}),
      ...(fortune || habit ? { reading: { ...(fortune ? { fortune } : {}), ...(habit ? { habit } : {}) } } : {}),
      experiment: { action: v('b-exp-action'), detail: v('b-exp-detail') },
      ...(ctaHeading ? { cta: { heading: ctaHeading, points: lines(v('b-cta-p')) } } : {}),
      ...(next.length ? { next } : {}),
      ...(faq.length ? { faq } : {}),
      // みんなの「わかる」は Phase 2 の投稿機能で作る。今ある見本はそのまま残す
      ...(a?.body?.voices ? { voices: a.body.voices } : {}),
    };
  }

  return {
    star, slug,
    payload: {
      kind: v('f-kind'),
      ...(noText ? { no: Number(noText) } : {}),
      title: v('f-title'),
      tags: splitList(v('f-tags')),
      keywords: splitList(v('f-keywords')),
      targetKeywords: splitList(v('f-target')),
      status: v('f-status'),
      publishedAt,
      body,
    },
  };
}

async function save(a: AdminArticle | null): Promise<void> {
  const msg = byId('f-msg');
  const { star, slug, payload } = readForm(a);
  if (!a && !/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) {
    msg.innerHTML = message('スラッグは半角の英小文字・数字・ハイフンで書いてください。', 'error');
    return;
  }
  if (!a && articles.some((x) => x.id === `${star}/${slug}`)) {
    msg.innerHTML = message('同じ星座に、同じスラッグの記事があります。', 'error');
    return;
  }
  try {
    const { article } = await api<{ article: AdminArticle }>('PUT', `/api/admin/articles/${star}/${slug}`, payload);
    const st = stateOf(article);
    const where = st === 'draft' ? '下書きとして保存しました。'
      : st === 'scheduled' ? `${fmt.format(new Date(article.publishedAt ?? ''))} に公開されます。`
      : 'サイトに出ています（サイトを開き直すと反映されます）。';
    await showList(`「${article.title}」を保存しました。${where}`);
  } catch (err) {
    msg.innerHTML = message((err as Error).message, 'error');
  }
}

/* ---------- アカウント（パスワードの変更・ログイン中の端末） ---------- */

interface AdminSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
}

const PASSWORD_MIN = 20; // server/admin.mjs と同じ

/** User-Agent → 「Edge（Windows）」のような短い名前 */
function deviceName(ua: string | null): string {
  if (!ua) return '不明な端末';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'ブラウザ';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser}（${os}）` : browser;
}

async function showAccount(flash = ''): Promise<void> {
  if (dirty && !window.confirm('保存していない変更があります。移動しますか？')) return;
  dirty = false;
  root.innerHTML = '<p class="ad-muted">読み込んでいます…</p>';
  const { sessions } = await api<{ sessions: AdminSession[] }>('GET', '/api/admin/sessions');

  root.innerHTML =
    (flash ? message(flash) : '') +
    `<h1 class="ad-h1">アカウント</h1>` +

    `<form class="ad-card ad-form ad-narrow" id="pw-form" novalidate>` +
    `<h2>パスワードを変える</h2>` +
    `<p class="ad-muted">変えると、この端末以外はすべてログアウトされます。</p>` +
    field('今のパスワード', `<input type="password" id="pw-current" autocomplete="current-password" required>`) +
    field('新しいパスワード', `<input type="password" id="pw-next" autocomplete="new-password" minlength="${PASSWORD_MIN}" required>`,
      `${PASSWORD_MIN}文字以上。ほかのサイトと同じものは使わない`) +
    field('新しいパスワード（確認）', `<input type="password" id="pw-confirm" autocomplete="new-password" required>`) +
    `<div id="pw-msg"></div>` +
    `<button type="submit" class="btn">パスワードを変える</button></form>` +

    `<section class="ad-card">` +
    `<div class="ad-bar"><h2>ログイン中の端末 <span class="ad-muted">${sessions.length}台</span></h2>` +
    `<button type="button" class="btn ghost danger" id="logout-all">すべての端末からログアウト</button></div>` +
    `<p class="ad-muted">見覚えのない端末があれば、その端末をログアウトさせて、パスワードを変えてください。ログインは${7}日で切れます。</p>` +
    `<table class="ad-table ad-sessions"><thead><tr><th>端末</th><th>IP</th><th>ログイン</th><th>最後に使った日時</th><th></th></tr></thead><tbody>` +
    sessions.map((s) =>
      `<tr><td>${esc(deviceName(s.userAgent))}${s.current ? ' <span class="ad-state new">この端末</span>' : ''}</td>` +
      `<td class="mono">${esc(s.ip ?? '—')}</td>` +
      `<td>${esc(fmt.format(new Date(s.createdAt)))}</td>` +
      `<td>${esc(fmt.format(new Date(s.lastSeenAt)))}</td>` +
      `<td>${s.current ? '' : `<button type="button" class="ad-link danger" data-revoke="${esc(s.id)}">ログアウトさせる</button>`}</td></tr>`,
    ).join('') +
    `</tbody></table></section>`;

  byId<HTMLFormElement>('pw-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const current = byId<HTMLInputElement>('pw-current').value;
    const next = byId<HTMLInputElement>('pw-next').value;
    const confirmation = byId<HTMLInputElement>('pw-confirm').value;
    const msg = byId('pw-msg');
    if (next.length < PASSWORD_MIN) {
      msg.innerHTML = message(`新しいパスワードは${PASSWORD_MIN}文字以上にしてください。`, 'error');
      return;
    }
    if (next !== confirmation) {
      msg.innerHTML = message('新しいパスワードと確認が一致しません。', 'error');
      return;
    }
    void (async () => {
      try {
        const { loggedOut } = await api<{ loggedOut: number }>('PUT', '/api/admin/password', { current, next });
        await showAccount(`パスワードを変えました。${loggedOut ? `ほかの端末 ${loggedOut} 台をログアウトさせました。` : ''}`);
      } catch (err) {
        msg.innerHTML = message((err as Error).message, 'error');
      }
    })();
  });

  byId('logout-all').addEventListener('click', () => {
    if (!window.confirm('この端末を含む、すべての端末からログアウトします。よろしいですか？')) return;
    void (async () => {
      await api('DELETE', '/api/admin/sessions');
      showLogin();
    })();
  });

  root.querySelector('.ad-sessions')?.addEventListener('click', (e) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-revoke]')?.dataset.revoke;
    if (!id || !window.confirm('この端末をログアウトさせますか？')) return;
    void (async () => {
      try {
        await api('DELETE', `/api/admin/sessions/${encodeURIComponent(id)}`);
        await showAccount('端末をログアウトさせました。');
      } catch (err) {
        root.insertAdjacentHTML('afterbegin', message((err as Error).message, 'error'));
      }
    })();
  });
}

/* ---------- お知らせの帯 ---------- */

interface AdminAnnouncement {
  id: string;
  message: string;
  tone: 'info' | 'warn';
  link?: { label: string; url: string };
  startsAt: string;
  endsAt?: string;
  updatedAt: string;
}

type AnnounceState = 'live' | 'scheduled' | 'ended';
const ANNOUNCE_LABEL: Record<AnnounceState, string> = { live: '表示中', scheduled: '予定', ended: '終了' };

function announceState(a: AdminAnnouncement, now = Date.now()): AnnounceState {
  if (Date.parse(a.startsAt) > now) return 'scheduled';
  if (a.endsAt && Date.parse(a.endsAt) <= now) return 'ended';
  return 'live';
}

/** サイトと同じ見た目の帯（style.css の .announce） */
function bannerPreview(message: string, tone: 'info' | 'warn', link?: { label: string; url: string }): string {
  return `<div class="announce is-${tone}"><div class="wrap"><p><span class="mono">${tone === 'warn' ? '大切なお知らせ' : 'お知らせ'}</span>` +
    `${esc(message || '（お知らせの文）')}${link?.label ? ` <a href="javascript:void 0">${esc(link.label)}</a>` : ''}</p>` +
    `<span class="announce-close" aria-hidden="true">×</span></div></div>`;
}

async function showAnnouncements(flash = '', editing: AdminAnnouncement | null | undefined = undefined): Promise<void> {
  if (dirty && !window.confirm('保存していない変更があります。移動しますか？')) return;
  dirty = false;
  root.innerHTML = '<p class="ad-muted">読み込んでいます…</p>';
  const { announcements } = await api<{ announcements: AdminAnnouncement[] }>('GET', '/api/admin/announcements');
  const now = Date.now();
  const e = editing ?? null;
  const isNewItem = e === null;

  root.innerHTML =
    (flash ? message(flash) : '') +
    `<h1 class="ad-h1">お知らせの帯</h1>` +
    `<p class="ad-muted">サイトのどのページでも、いちばん上に出ます。期間が終わると自動で消えます。読んだ人は「×」で閉じられます（サイトを開き直すとまた出ます）。</p>` +

    `<form class="ad-card ad-form" id="an-form" novalidate>` +
    `<h2>${isNewItem ? '新しいお知らせ' : 'お知らせを直す'}</h2>` +
    field('お知らせの文', `<textarea id="an-message" rows="2" maxlength="200" required>${esc(e?.message ?? '')}</textarea>`, '200文字まで。短く、1文で（改行は空白になります）') +
    `<div class="ad-cols">` +
    field('種類', `<select id="an-tone"><option value="info"${e?.tone !== 'warn' ? ' selected' : ''}>ふつう</option>` +
      `<option value="warn"${e?.tone === 'warn' ? ' selected' : ''}>注意（メンテナンス・障害など）</option></select>`) +
    field('リンクの文言', `<input type="text" id="an-link-label" maxlength="30" value="${esc(e?.link?.label ?? '')}">`, '任意。例: 詳しく見る') +
    field('リンク先', `<input type="text" id="an-link-url" maxlength="500" value="${esc(e?.link?.url ?? '')}" placeholder="#soudan または https://…">`,
      'サイト内は #soudan のように、外部は https:// から') +
    `</div><div class="ad-cols">` +
    field('表示を始める日時', `<input type="datetime-local" id="an-starts" value="${toLocalInput(e?.startsAt)}">`) +
    field('表示を終える日時', `<input type="datetime-local" id="an-ends" value="${e?.endsAt ? toLocalInput(e.endsAt) : ''}">`, '空なら終わりを決めない（自分で消すまで出る）') +
    `</div>` +
    `<div class="ad-field"><span>見え方</span><div class="an-preview" id="an-preview"></div></div>` +
    `<div id="an-msg"></div>` +
    `<div class="ad-actions"><span><button type="submit" class="btn">${isNewItem ? '追加する' : '保存する'}</button>` +
    (isNewItem ? '' : ` <button type="button" class="ad-link" id="an-cancel">新しく書く</button>`) + `</span>` +
    (isNewItem ? '' : `<button type="button" class="ad-link danger" id="an-delete">このお知らせを消す</button>`) +
    `</div></form>` +

    `<table class="ad-table"><thead><tr><th>状態</th><th>種類</th><th>お知らせ</th><th>期間</th></tr></thead><tbody>` +
    (announcements.length ? announcements.map((a) => {
      const st = announceState(a, now);
      return `<tr data-an="${esc(a.id)}" tabindex="0"${e?.id === a.id ? ' class="ad-selected"' : ''}>` +
        `<td><span class="ad-state ${st === 'live' ? 'new' : st === 'scheduled' ? 'scheduled' : 'draft'}">${ANNOUNCE_LABEL[st]}</span></td>` +
        `<td>${a.tone === 'warn' ? '注意' : 'ふつう'}</td>` +
        `<td class="ad-title">${esc(a.message)}${a.link ? ` <span class="ad-muted">→ ${esc(a.link.url)}</span>` : ''}</td>` +
        `<td>${esc(fmt.format(new Date(a.startsAt)))} 〜 ${a.endsAt ? esc(fmt.format(new Date(a.endsAt))) : '終わりなし'}</td></tr>`;
    }).join('') : `<tr><td colspan="4" class="ad-muted">まだお知らせはありません。</td></tr>`) +
    `</tbody></table>`;

  const form = byId<HTMLFormElement>('an-form');
  const v = (id: string): string => byId<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id).value.trim();
  const readAnnouncement = (): Record<string, unknown> => {
    const label = v('an-link-label');
    const url = v('an-link-url');
    return {
      message: v('an-message'),
      tone: v('an-tone'),
      link: label || url ? { label, url } : null,
      startsAt: v('an-starts') ? new Date(v('an-starts')).toISOString() : new Date().toISOString(),
      endsAt: v('an-ends') ? new Date(v('an-ends')).toISOString() : null,
    };
  };
  const updatePreview = (): void => {
    const a = readAnnouncement();
    byId('an-preview').innerHTML = bannerPreview(String(a.message), a.tone === 'warn' ? 'warn' : 'info',
      (a.link as { label: string; url: string } | null) ?? undefined);
  };
  updatePreview();
  form.addEventListener('input', () => { dirty = true; updatePreview(); });
  form.addEventListener('change', updatePreview);

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const payload = readAnnouncement();
    void (async () => {
      try {
        if (e) await api('PUT', `/api/admin/announcements/${e.id}`, payload);
        else await api('POST', '/api/admin/announcements', payload);
        dirty = false;
        await showAnnouncements(isNewItem ? 'お知らせを追加しました。サイトを開き直すと出ます。' : 'お知らせを保存しました。サイトを開き直すと反映されます。');
      } catch (err) {
        byId('an-msg').innerHTML = message((err as Error).message, 'error');
      }
    })();
  });

  if (e) {
    byId('an-cancel').addEventListener('click', () => void showAnnouncements());
    byId('an-delete').addEventListener('click', () => {
      if (!window.confirm('このお知らせを消しますか？')) return;
      void (async () => {
        try {
          await api('DELETE', `/api/admin/announcements/${e.id}`);
          dirty = false;
          await showAnnouncements('お知らせを消しました。');
        } catch (err) {
          byId('an-msg').innerHTML = message((err as Error).message, 'error');
        }
      })();
    });
  }

  const open = (el: Element | null): void => {
    const id = el?.closest<HTMLElement>('[data-an]')?.dataset.an;
    const a = announcements.find((x) => x.id === id);
    if (a) void showAnnouncements('', a);
  };
  root.querySelector('.ad-table tbody')?.addEventListener('click', (ev) => open(ev.target as Element));
  root.querySelector('.ad-table tbody')?.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Enter') open(ev.target as Element);
  });
}

/* ---------- 数字（利用状況の集計） ---------- */

interface Stats {
  days: number;
  totals: Record<string, number>;
  daily: { day: string; event: string; n: number }[];
  byKey: { event: string; key: string; source: string; n: number }[];
  articles: Record<string, { title: string; no: number }>;
}

const EVENT_LABEL: Record<string, string> = {
  article_view: '記事の閲覧', vent: '吐き出し', quiz_done: '診断の完了', pr_click: 'PR のクリック', card_draw: '星座カード',
};
const SOURCE_LABEL: Record<string, string> = {
  posts: 'トップの新着', vent: '吐き出しの結果', star: '星座ページ', list: '記事一覧', related: '記事の横',
  self: '知る', growth: '変わる', seeds: '種の記録', other: 'その他', direct: '直接・検索など',
};
const PR_LABEL: Record<string, string> = {
  top: 'トップ', article: '記事の本文', 'article-side': '記事の横', star: '星座ページ', growth: '変わる', seeds: '種の記録',
};

let statsDays = 7;

const num = (n: number): string => n.toLocaleString('ja-JP');
const pct = (a: number, b: number): string => (b ? `${Math.round((a / b) * 100)}%` : '—');

async function showStats(): Promise<void> {
  if (dirty && !window.confirm('保存していない変更があります。移動しますか？')) return;
  dirty = false;
  root.innerHTML = '<p class="ad-muted">読み込んでいます…</p>';
  const s = await api<Stats>('GET', `/api/admin/stats?days=${statsDays}`);
  const t = (e: string): number => s.totals[e] ?? 0;
  const sumBy = (event: string, by: 'key' | 'source'): Map<string, number> => {
    const m = new Map<string, number>();
    s.byKey.filter((r) => r.event === event).forEach((r) => m.set(r[by], (m.get(r[by]) ?? 0) + r.n));
    return m;
  };

  // 日ごと（期間の全日を並べる。記録のない日は 0）
  const days: string[] = [];
  for (let i = s.days - 1; i >= 0; i--) {
    const d = new Date(Date.now() + 9 * 3600_000 - i * 86_400_000); // 日本時間の日付
    days.push(d.toISOString().slice(0, 10));
  }
  const cell = (day: string, e: string): number => s.daily.find((r) => r.day === day && r.event === e)?.n ?? 0;
  const dailyEvents = ['article_view', 'vent', 'quiz_done', 'pr_click', 'card_draw'];

  // 記事のランキング
  const articleRows = new Map<string, { total: number; sources: Map<string, number> }>();
  s.byKey.filter((r) => r.event === 'article_view').forEach((r) => {
    const row = articleRows.get(r.key) ?? { total: 0, sources: new Map<string, number>() };
    row.total += r.n;
    row.sources.set(r.source, (row.sources.get(r.source) ?? 0) + r.n);
    articleRows.set(r.key, row);
  });
  const ranking = [...articleRows.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 30);
  const viewSources = sumBy('article_view', 'source');

  // 星座ごと
  const vent = sumBy('vent', 'key');
  const quiz = sumBy('quiz_done', 'key');
  const card = sumBy('card_draw', 'key');
  const pr = sumBy('pr_click', 'key');

  root.innerHTML =
    `<div class="ad-bar"><h1 class="ad-h1">数字</h1><div class="ad-period" role="group" aria-label="期間">` +
    [7, 30, 90].map((d) => `<button type="button" data-days="${d}" aria-pressed="${d === s.days}">${d}日</button>`).join('') +
    `</div></div>` +
    `<p class="ad-muted">直近${s.days}日（今日を含む・日本時間）。誰が何をしたかは記録せず、回数だけを数えています。記事の閲覧は、同じ端末・同じ日・同じ記事を1回と数えます。</p>` +

    `<div class="ad-kpis">` +
    dailyEvents.map((e) => `<div class="ad-kpi"><span>${EVENT_LABEL[e]}</span><b>${num(t(e))}</b>` +
      (e === 'vent' ? `<small>辞書の語なし ${num(t('vent_no_match'))}（${pct(t('vent_no_match'), t('vent'))}）</small>` : '') +
      (e === 'pr_click' ? `<small>記事の閲覧あたり ${pct(t('pr_click'), t('article_view'))}</small>` : '') +
      `</div>`).join('') +
    `</div>` +

    `<section class="ad-card"><h2>日ごと</h2><div class="ad-scroll"><table class="ad-table ad-num"><thead><tr><th>日付</th>` +
    dailyEvents.map((e) => `<th>${EVENT_LABEL[e]}</th>`).join('') + `</tr></thead><tbody>` +
    [...days].reverse().map((d) => `<tr><td class="mono">${d}</td>${dailyEvents.map((e) => `<td>${num(cell(d, e))}</td>`).join('')}</tr>`).join('') +
    `</tbody></table></div></section>` +

    `<section class="ad-card"><h2>よく読まれた記事</h2>` +
    (ranking.length
      ? `<table class="ad-table"><thead><tr><th>No</th><th>記事</th><th class="r">閲覧</th><th>どこから</th></tr></thead><tbody>` +
        ranking.map(([id, row]) => {
          const a = s.articles[id];
          const from = [...row.sources.entries()].sort((x, y) => y[1] - x[1])
            .map(([src, n]) => `${esc(SOURCE_LABEL[src] ?? src)} ${num(n)}`).join('・');
          return `<tr><td class="mono">${a ? String(a.no).padStart(3, '0') : '—'}</td><td class="ad-title">${esc(a?.title ?? id)}</td>` +
            `<td class="r">${num(row.total)}</td><td class="ad-muted">${from}</td></tr>`;
        }).join('') + `</tbody></table>`
      : `<p class="ad-muted">この期間に読まれた記事はまだありません。</p>`) +
    `</section>` +

    `<div class="ad-two">` +
    `<section class="ad-card"><h2>記事をどこから開いたか</h2><table class="ad-table ad-num"><tbody>` +
    (viewSources.size
      ? [...viewSources.entries()].sort((a, b) => b[1] - a[1]).map(([src, n]) =>
        `<tr><td>${esc(SOURCE_LABEL[src] ?? src)}</td><td>${num(n)}</td><td class="ad-muted">${pct(n, t('article_view'))}</td></tr>`).join('')
      : `<tr><td class="ad-muted">まだありません</td></tr>`) +
    `</tbody></table></section>` +
    `<section class="ad-card"><h2>PR のクリック（置き場所ごと）</h2><table class="ad-table ad-num"><tbody>` +
    (pr.size
      ? [...pr.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<tr><td>${esc(PR_LABEL[k] ?? k)}</td><td>${num(n)}</td></tr>`).join('')
      : `<tr><td class="ad-muted">まだありません</td></tr>`) +
    `</tbody></table></section></div>` +

    `<section class="ad-card"><h2>星座ごと</h2><p class="ad-muted">吐き出しは推定した「今夜の星座」、診断は結果の星座、カードは引いた星座です。</p>` +
    `<div class="ad-scroll"><table class="ad-table ad-num"><thead><tr><th>星座</th><th>吐き出し</th><th>診断の結果</th><th>星座カード</th></tr></thead><tbody>` +
    STARS.map((st) => `<tr><td>${starIcon(st.id)}${esc(st.name)}<span class="ad-muted">（${esc(st.view)}）</span></td>` +
      `<td>${num(vent.get(st.id) ?? 0)}</td><td>${num(quiz.get(st.id) ?? 0)}</td><td>${num(card.get(st.id) ?? 0)}</td></tr>`).join('') +
    `<tr><td class="ad-muted">大きく揺れている星座なし</td><td></td><td>${num(quiz.get('none') ?? 0)}</td><td></td></tr>` +
    `</tbody></table></div></section>`;

  root.querySelector('.ad-period')?.addEventListener('click', (e) => {
    const d = Number((e.target as HTMLElement).closest<HTMLButtonElement>('[data-days]')?.dataset.days);
    if ([7, 30, 90].includes(d)) {
      statsDays = d;
      void showStats();
    }
  });
}

/* ---------- 入口 ---------- */

initThemeSwitches();
byId('ad-stats').addEventListener('click', () => void showStats());
byId('ad-announce').addEventListener('click', () => void showAnnouncements());

byId('ad-articles').addEventListener('click', () => {
  if (!dirty || window.confirm('保存していない変更があります。移動しますか？')) void showList();
});
byId('ad-account').addEventListener('click', () => void showAccount());

byId('ad-logout').addEventListener('click', () => {
  void (async () => {
    await api('POST', '/api/admin/logout').catch(() => null);
    showLogin();
  })();
});

window.addEventListener('beforeunload', (e) => {
  if (dirty) e.preventDefault();
});

void (async () => {
  try {
    await api('GET', '/api/admin/me');
    await showList();
  } catch (err) {
    if ((err as ApiError).status === 404) {
      root.innerHTML = message('管理画面が有効になっていません。サーバーの .env に ADMIN_PASSWORD_HASH を設定してください（npm run admin:password）。', 'error');
    } else if ((err as ApiError).status === 401) {
      showLogin();
    } else {
      root.innerHTML = message((err as Error).message, 'error');
    }
  }
})();
