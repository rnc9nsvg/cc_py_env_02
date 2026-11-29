// 全ステージについて「解ける構成がある」「ダメな構成ではクリアにならない」を確かめる。
// 解法とダメな例は tests/stage-cases/<ステージid>.json に書く。
import { describe, expect, it } from 'vitest';
import { STAGES } from '../src/stages';
import { parseBoard } from '../src/stages/schema';
import { judge } from '../src/sim/judge';
import type { Board } from '../src/sim/types';

interface Case { note: string; nodes: unknown[]; edges: unknown[] }
interface StageCases { solutions: Case[]; bad: Case[] }

const caseFiles = import.meta.glob('./stage-cases/*.json', { eager: true, import: 'default' }) as Record<string, StageCases>;
const casesFor = (id: string) => caseFiles[`./stage-cases/${id}.json`];

const describeBoard = (b: Board) =>
  `${b.nodes.map((n) => n.id).join(',')} / ${b.edges.map((e) => `${e.from}->${e.to}`).join(',')}`;

describe('ステージ一覧', () => {
  it('22ステージが読み込める', () => {
    expect(STAGES.map((s) => s.id)).toEqual(['1-1', '1-2', '1-3', '1-4', '1-5', '2-1', '2-2', '2-3', '2-4', '3-1', '3-2', '3-3', '3-4', '4-1', '4-2', '4-3', '4-4', '4-5', '4-6', '4-7', '4-8', '4-9']);
  });

  it('第3章は最初から構成が置いてある', () => {
    for (const s of STAGES.filter((s) => s.chapter === 3)) {
      expect(s.prePlaced.nodes.length, s.id).toBeGreaterThan(1);
    }
  });
});

describe.each(STAGES.map((s) => [s.id, s] as const))('ステージ %s', (id, stage) => {
  const cases = casesFor(id);

  it('解法とダメな例のファイルがある', () => {
    expect(cases, `tests/stage-cases/${id}.json がない`).toBeDefined();
    expect(cases.solutions.length).toBeGreaterThan(0);
    expect(cases.bad.length).toBeGreaterThan(0);
  });

  it('最初の盤面のままではクリアにならない', () => {
    expect(judge(stage.prePlaced, stage).cleared).toBe(false);
  });

  it('ユーザーしかいない盤面ではクリアにならない', () => {
    const userOnly: Board = { nodes: stage.prePlaced.nodes.filter((n) => n.type === 'user'), edges: [] };
    expect(judge(userOnly, stage).cleared).toBe(false);
  });

  for (const c of cases?.solutions ?? []) {
    it(`解法「${c.note}」でクリアできる`, () => {
      const board = parseBoard(c, `${id} 解法`);
      const j = judge(board, stage);
      const failed = j.checks.filter((x) => !x.ok).map((x) => `${x.label}（${x.detail}）`);
      expect(failed, describeBoard(board)).toEqual([]);
      expect(j.cleared).toBe(true);
    });
  }

  for (const c of cases?.bad ?? []) {
    it(`ダメな例「${c.note}」はクリアにならない`, () => {
      const board = parseBoard(c, `${id} ダメな例`);
      expect(judge(board, stage).cleared, describeBoard(board)).toBe(false);
    });
  }
});
