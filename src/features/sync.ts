import { isMonth } from '../data/stars';
import { loadBirthMonth, saveLocalBirthMonth } from '../lib/birthStore';
import { enqueue, fetchState, flush } from '../lib/remote';
import { loadSeeds, replaceLocalSeeds } from '../lib/seedStore';

/**
 * 起動時に端末（localStorage）とサーバーの DB をそろえる。
 *
 * 1. 送信待ちを先に全部送る。送り切れないうちは取り込まない（消した種がサーバーから戻らないように）
 * 2. 端末にしかない種・内容が違う種はサーバーへ送る（この機能より前に記録した種もここで移る）
 * 3. サーバーにしかない種は端末に取り込む（ブラウザの保存データだけが消えた場合など）
 * 4. 生まれ月は端末の値を優先し、端末が未設定のときだけサーバーの値を使う
 *
 * サーバーに届かないときは何もしない。画面は端末の記録だけで今までどおり動く。
 */
export async function syncWithServer(onLocalChanged: () => void): Promise<void> {
  if (!(await flush())) return;
  const remote = await fetchState();
  if (!remote) return;

  let changed = false;

  const local = loadSeeds();
  const remoteById = new Map(remote.seeds.map((s) => [s.id, s]));
  const localIds = new Set(local.map((s) => s.id));
  const toPush = local.filter((s) => {
    const r = remoteById.get(s.id);
    return !r || JSON.stringify(r) !== JSON.stringify(s);
  });
  const onlyRemote = remote.seeds.filter((s) => !localIds.has(s.id));
  if (toPush.length) enqueue({ t: 'seeds', seeds: toPush });
  if (onlyRemote.length && replaceLocalSeeds([...local, ...onlyRemote])) changed = true;

  const localBirth = loadBirthMonth();
  const remoteBirth = isMonth(Number(remote.birthMonth)) ? remote.birthMonth : null;
  if (localBirth !== null && localBirth !== remoteBirth) enqueue({ t: 'birth', month: localBirth });
  else if (localBirth === null && remoteBirth !== null && saveLocalBirthMonth(remoteBirth)) changed = true;

  if (changed) onLocalChanged();
}

/** 起動時の同期と、通信が戻ったときの再送 */
export function initSync(onLocalChanged: () => void): void {
  void syncWithServer(onLocalChanged);
  window.addEventListener('online', () => void flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flush();
  });
}
