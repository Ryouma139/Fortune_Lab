import type { Month } from '../types';
import { isMonth } from '../data/stars';
import { enqueue } from './remote';

/**
 * 選んだ生まれ月の保存先。localStorage に保存し、サーバーの DB にも送る（src/lib/remote.ts）。
 * 「変わる」の1週間の実験を生まれ星座に合わせるために使う。
 */
const KEY = 'fortunelab.birthMonth.v1';

export function loadBirthMonth(): Month | null {
  try {
    const n = Number(localStorage.getItem(KEY));
    return isMonth(n) ? n : null;
  } catch {
    return null;
  }
}

/** 端末側だけに書く。書けたら true */
export function saveLocalBirthMonth(m: Month | null): boolean {
  try {
    if (m === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(m));
    return true;
  } catch {
    return false; /* 保存できない環境でも画面は壊さない */
  }
}

export function saveBirthMonth(m: Month | null): void {
  if (loadBirthMonth() === m) return;
  if (saveLocalBirthMonth(m)) enqueue({ t: 'birth', month: m });
}
