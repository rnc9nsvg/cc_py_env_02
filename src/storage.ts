// 進み具合と、ステージごとの組みかけの盤面を、ブラウザのローカルストレージに保存する。
// プライベートモードなどで使えなくても、ゲームはそのまま遊べるようにする。
import type { Board } from './sim/types';

const KEY = 'arch-puzzle.progress.v1';
/** 組みかけの盤面。{ ステージid: 盤面 } の形で1つのキーにまとめる */
const BOARDS_KEY = 'arch-puzzle.boards.v1';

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

function loadBoards(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(BOARDS_KEY);
    if (!raw) return {};
    const all = JSON.parse(raw);
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

/**
 * 保存してある組みかけの盤面を、読み込んだそのままの形で返す。なければ null。
 * 今のステージに合うかどうかは、使う側で restoreBoard（src/stages/schema.ts）を通して確かめる
 */
export function loadSavedBoard(stageId: string): unknown {
  return loadBoards()[stageId] ?? null;
}

/** 組みかけの盤面を保存する。null なら、そのステージの保存を消す */
export function saveBoard(stageId: string, board: Board | null): void {
  try {
    const all = loadBoards();
    if (board) all[stageId] = board;
    else delete all[stageId];
    localStorage.setItem(BOARDS_KEY, JSON.stringify(all));
  } catch {
    // 保存できなくても遊べるので何もしない
  }
}
