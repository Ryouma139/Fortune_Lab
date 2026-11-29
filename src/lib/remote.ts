import type { Month, Seed } from '../types';

/**
 * サーバー（server/index.mjs）への送信。
 *
 * 画面は今までどおり localStorage を読み書きし、変更だけを「送信待ち」に積んで後から送る。
 * 送信待ちも localStorage に置くので、オフラインやサーバー停止中の変更も、次に開いたときに送られる。
 * 匿名 ID は httpOnly Cookie で、初回の通信でサーバーが発行する。
 */

export type RemoteOp =
  | { t: 'seed'; seed: Seed }
  | { t: 'seeds'; seeds: Seed[] }
  | { t: 'delSeed'; id: string }
  | { t: 'clearSeeds' }
  | { t: 'birth'; month: Month | null };

type Queued = RemoteOp & { k: string };

export interface RemoteState {
  birthMonth: Month | null;
  seeds: Seed[];
}

const OUTBOX_KEY = 'fortunelab.outbox.v1';
const MAX_OUTBOX = 1000;

function readOutbox(): Queued[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as Queued[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(ops: Queued[]): void {
  try {
    if (ops.length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(ops.slice(-MAX_OUTBOX)));
    else localStorage.removeItem(OUTBOX_KEY);
  } catch {
    /* 保存できない環境では送信待ちを持てない（画面は壊さない） */
  }
}

export function hasPending(): boolean {
  return readOutbox().length > 0;
}

/** 変更を送信待ちに積み、すぐ送ってみる */
export function enqueue(op: RemoteOp): void {
  const k = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  writeOutbox([...readOutbox(), { ...op, k }]);
  void flush();
}

function request(op: RemoteOp): [method: string, path: string, body?: unknown] {
  switch (op.t) {
    case 'seed': return ['PUT', `/api/seeds/${encodeURIComponent(op.seed.id)}`, op.seed];
    case 'seeds': return ['PUT', '/api/seeds', { seeds: op.seeds }];
    case 'delSeed': return ['DELETE', `/api/seeds/${encodeURIComponent(op.id)}`];
    case 'clearSeeds': return ['DELETE', '/api/seeds'];
    case 'birth': return ['PUT', '/api/birth-month', { month: op.month }];
  }
}

/** 時間をおけば通る 4xx（回数超過など）。それ以外の 4xx は送り直しても通らない */
const RETRYABLE_4XX = new Set([408, 425, 429]);

/** サーバーが「この秒数は待って」と言ってきた分（Retry-After） */
let serverWaitMs = 0;

function noteRetryAfter(res: Response): void {
  const sec = Number(res.headers.get('Retry-After'));
  if (Number.isFinite(sec) && sec > 0) serverWaitMs = Math.max(serverWaitMs, sec * 1000);
}

/** 送れたら true。サーバーに届かない・一時的に断られたなら false（あとで送り直す） */
async function sendOne(op: RemoteOp): Promise<boolean> {
  const [method, path, body] = request(op);
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.ok) return true;
  if (res.status >= 400 && res.status < 500 && !RETRYABLE_4XX.has(res.status)) {
    // 送り直しても通らないので捨てる（キューが詰まらないように）
    console.warn(`[remote] ${method} ${path} を破棄しました: ${res.status}`);
    return true;
  }
  noteRetryAfter(res);
  return false;
}

/* ---------- 送れなかったときの再送（だんだん間隔を空ける） ---------- */

const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
let retryDelay = RETRY_MIN_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry(): void {
  if (retryTimer || !readOutbox().length) return;
  const delay = Math.max(retryDelay, serverWaitMs);
  serverWaitMs = 0;
  retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush();
  }, delay);
}

function resetRetry(): void {
  retryDelay = RETRY_MIN_MS;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/**
 * 最初の通信で匿名 ID（Cookie）が発行される。Cookie が無いまま送信と状態取得が同時に出ると
 * 1人に匿名 ID が2つできてしまうので、送信はこの最初の状態取得が終わってから始める。
 */
let firstContact: Promise<RemoteState | null> | null = null;

let flushing: Promise<boolean> | null = null;

/** 送信待ちを古い順に送る。全部送れたら true */
export function flush(): Promise<boolean> {
  // 送っている最中に積まれた分は、今の送信が終わってからもう一度送る
  if (flushing) return flushing.then((ok) => (ok ? flush() : false));
  const run = (async () => {
    try {
      if (!readOutbox().length) return true;
      firstContact ??= fetchState();
      if (!(await firstContact)) {
        firstContact = null; // 届かなかったので、次の送信でもう一度試す
        return false;
      }
      for (;;) {
        const [head] = readOutbox();
        if (!head) return true;
        if (!(await sendOne(head))) return false;
        writeOutbox(readOutbox().filter((o) => o.k !== head.k));
      }
    } catch {
      return false; // オフライン・サーバー停止中
    }
  })();
  flushing = run;
  // 空のときは run が同期的に終わるので、代入の後で外す（finally で外すと代入前に走ってしまう）
  void run.then((ok) => {
    if (flushing === run) flushing = null;
    if (ok) resetRetry();
    else scheduleRetry();
  });
  return run;
}

/** サーバー上の状態。取れなければ null */
export function fetchState(): Promise<RemoteState | null> {
  const p = getState();
  firstContact ??= p;
  return p;
}

async function getState(): Promise<RemoteState | null> {
  try {
    const res = await fetch('/api/state', { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      noteRetryAfter(res);
      return null;
    }
    return (await res.json()) as RemoteState;
  } catch {
    return null;
  }
}
