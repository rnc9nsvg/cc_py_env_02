// 進み具合をブラウザのローカルストレージに保存する。
// プライベートモードなどで使えなくても、ゲームはそのまま遊べるようにする。
const KEY = 'arch-puzzle.progress.v1';

export interface Progress {
  cleared: string[];
  seenCards: string[];
}

const empty = (): Progress => ({ cleared: [], seenCards: [] });

export function loadProgress(): Progress {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const p = JSON.parse(raw);
    return {
      cleared: Array.isArray(p.cleared) ? p.cleared.filter((x: unknown) => typeof x === 'string') : [],
      seenCards: Array.isArray(p.seenCards) ? p.seenCards.filter((x: unknown) => typeof x === 'string') : [],
    };
  } catch {
    return empty();
  }
}

export function saveProgress(p: Progress): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // 保存できなくても遊べるので何もしない
  }
}
