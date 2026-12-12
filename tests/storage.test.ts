// 組みかけの盤面の保存と、保存した盤面を今のステージで使えるかの確かめ。
// テストはブラウザなしで動くので、ローカルストレージは Map で作った代わりのものを使う。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STAGES } from '../src/stages';
import { parseBoard, restoreBoard } from '../src/stages/schema';
import { loadProgress, loadSavedBoard, saveBoard, saveProgress } from '../src/storage';
import type { Board, Stage } from '../src/sim/types';

interface Case { note: string; nodes: unknown[]; edges: unknown[] }
interface StageCases { solutions: Case[]; bad: Case[] }
const caseFiles = import.meta.glob('./stage-cases/*.json', { eager: true, import: 'default' }) as Record<string, StageCases>;

const stage = (id: string): Stage => STAGES.find((s) => s.id === id)!;
/** 保存して読み直したときと同じように、JSON を通した形にする */
const viaJson = (b: Board): unknown => JSON.parse(JSON.stringify(b));

let store: Map<string, string>;

function fakeStorage(s: Map<string, string>) {
  return {
    getItem: (k: string) => s.get(k) ?? null,
    setItem: (k: string, v: string) => void s.set(k, v),
    removeItem: (k: string) => void s.delete(k),
    clear: () => s.clear(),
    key: (i: number) => [...s.keys()][i] ?? null,
    get length() {
      return s.size;
    },
  };
}

beforeEach(() => {
  store = new Map();
  (globalThis as any).localStorage = fakeStorage(store);
});

afterEach(() => {
  delete (globalThis as any).localStorage;
});

describe('組みかけの盤面の保存', () => {
  const s11 = stage('1-1');
  const solution = parseBoard(caseFiles['./stage-cases/1-1.json'].solutions[0], '1-1 解法');

  it('保存して読み直すと、同じ盤面に戻る', () => {
    saveBoard('1-1', solution);
    expect(restoreBoard(loadSavedBoard('1-1'), s11)).toEqual(solution);
  });

  it('保存していないステージは null', () => {
    saveBoard('1-1', solution);
    expect(loadSavedBoard('1-2')).toBeNull();
  });

  it('ステージごとに別々に保存される', () => {
    const s12 = stage('1-2');
    const sol12 = parseBoard(caseFiles['./stage-cases/1-2.json'].solutions[0], '1-2 解法');
    saveBoard('1-1', solution);
    saveBoard('1-2', sol12);
    expect(restoreBoard(loadSavedBoard('1-1'), s11)).toEqual(solution);
    expect(restoreBoard(loadSavedBoard('1-2'), s12)).toEqual(sol12);
  });

  it('null を保存すると、そのステージの保存だけ消える', () => {
    saveBoard('1-1', solution);
    saveBoard('1-2', solution);
    saveBoard('1-1', null);
    expect(loadSavedBoard('1-1')).toBeNull();
    expect(loadSavedBoard('1-2')).not.toBeNull();
  });

  it('進み具合（クリア済み）の保存には影響しない', () => {
    saveProgress({ cleared: ['1-1'], seenCards: ['1-1'] });
    saveBoard('1-2', solution);
    saveBoard('1-2', null);
    expect(loadProgress()).toEqual({ cleared: ['1-1'], seenCards: ['1-1'] });
  });

  it('保存が壊れていたら null（エラーにしない）', () => {
    store.set('arch-puzzle.boards.v1', '{こわれた');
    expect(loadSavedBoard('1-1')).toBeNull();
    store.set('arch-puzzle.boards.v1', '[1,2,3]');
    expect(loadSavedBoard('1-1')).toBeNull();
  });

  it('ローカルストレージが使えなくてもエラーにしない', () => {
    (globalThis as any).localStorage = {
      getItem: () => {
        throw new Error('使えない');
      },
      setItem: () => {
        throw new Error('使えない');
      },
    };
    expect(() => saveBoard('1-1', solution)).not.toThrow();
    expect(loadSavedBoard('1-1')).toBeNull();
  });

  it('ローカルストレージがない環境でもエラーにしない', () => {
    delete (globalThis as any).localStorage;
    expect(() => saveBoard('1-1', solution)).not.toThrow();
    expect(loadSavedBoard('1-1')).toBeNull();
  });
});

describe('保存した盤面を今のステージで使えるか', () => {
  describe.each(STAGES.map((s) => [s.id, s] as const))('ステージ %s', (id, s) => {
    it('最初の盤面は、そのまま使える', () => {
      expect(restoreBoard(viaJson(s.prePlaced), s)).toEqual(s.prePlaced);
    });
    for (const c of caseFiles[`./stage-cases/${id}.json`]?.solutions ?? []) {
      it(`解法「${c.note}」は、保存して読み直しても使える`, () => {
        const board = parseBoard(c, `${id} 解法`);
        expect(restoreBoard(viaJson(board), s)).toEqual(board);
      });
    }
  });

  const s47 = stage('4-7');
  const base = viaJson(s47.prePlaced) as any;
  const withWeb = (edges: unknown[]) => ({
    nodes: [...base.nodes, { id: 'webserver1', type: 'webserver', x: 1, y: 2 }],
    edges,
  });

  it('何もない・形がおかしいものは使わない', () => {
    expect(restoreBoard(null, s47)).toBeNull();
    expect(restoreBoard(undefined, s47)).toBeNull();
    expect(restoreBoard('盤面', s47)).toBeNull();
    expect(restoreBoard({ nodes: 'x' }, s47)).toBeNull();
    expect(restoreBoard({ nodes: [{ id: 'a', type: 'なぞ', x: 0, y: 0 }], edges: [] }, s47)).toBeNull();
  });

  it('盤面の外にある部品は使わない', () => {
    expect(restoreBoard({ ...base, nodes: [...base.nodes, { id: 'webserver1', type: 'webserver', x: 9, y: 9 }] }, s47)).toBeNull();
  });

  it('消せない部品（外部サービス）の場所が変わっていたら使わない', () => {
    const moved = { ...base, nodes: base.nodes.map((n: any) => (n.type === 'external' ? { ...n, x: (n.x + 1) % 4 } : n)) };
    expect(restoreBoard(moved, s47)).toBeNull();
  });

  it('消せない部品（外部サービス）の名前や上限が変わっていたら使わない', () => {
    const renamed = { ...base, nodes: base.nodes.map((n: any) => (n.type === 'external' ? { ...n, name: '別の会社' } : n)) };
    expect(restoreBoard(renamed, s47)).toBeNull();
    const limited = { ...base, nodes: base.nodes.map((n: any) => (n.type === 'external' ? { ...n, limit: 1 } : n)) };
    expect(restoreBoard(limited, s47)).toBeNull();
  });

  it('消せない部品がなくなっていたら使わない', () => {
    expect(restoreBoard({ ...base, nodes: base.nodes.filter((n: any) => n.type !== 'external') }, s47)).toBeNull();
  });

  it('置ける数より多く置いてあったら使わない', () => {
    const tooMany = { ...base, nodes: [...base.nodes, { id: 'webserver1', type: 'webserver', x: 1, y: 2 }, { id: 'webserver2', type: 'webserver', x: 2, y: 2 }] };
    expect(restoreBoard(tooMany, s47)).toBeNull();
  });

  it('このステージで使えない部品が置いてあったら使わない', () => {
    expect(restoreBoard({ ...base, nodes: [...base.nodes, { id: 'cache1', type: 'cache', x: 1, y: 2 }] }, s47)).toBeNull();
  });

  it('つなげないつなぎ方が入っていたら使わない', () => {
    const ship = base.nodes.find((n: any) => n.type === 'external').id;
    expect(restoreBoard(withWeb([{ from: ship, to: 'webserver1' }]), s47)).toBeNull();
  });

  it('このステージでまだ使えないやり直し方は使わない', () => {
    const ship = base.nodes.find((n: any) => n.type === 'external').id;
    const ok = withWeb([{ from: 'user', to: 'webserver1' }, { from: 'webserver1', to: ship, retry: 'immediate' }]);
    const ng = withWeb([{ from: 'user', to: 'webserver1' }, { from: 'webserver1', to: ship, retry: 'backoff' }]);
    expect(restoreBoard(ok, s47)).not.toBeNull();
    expect(restoreBoard(ng, s47)).toBeNull();
  });
});
