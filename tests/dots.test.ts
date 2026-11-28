import { describe, expect, it } from 'vitest';
import { MAX_DOTS_PER_EDGE, MAX_DROP_DOTS, MAX_FLOW_DOTS, loadLevel, planDots } from '../src/ui/dots';
import type { TickResult } from '../src/sim/types';

const stat = (dropped = 0) => ({ incoming: 0, processed: 0, dropped, deadEnd: 0, load: 0, down: false });

describe('点の数の上限', () => {
  it('たくさん流れても画面上の点は上限まで', () => {
    const edges: Record<string, number> = {};
    for (let i = 0; i < 12; i++) edges[`a${i}->b${i}`] = 1000;
    const nodes: TickResult['nodes'] = {};
    for (let i = 0; i < 10; i++) nodes[`n${i}`] = stat(500);
    const plan = planDots({ tick: 0, generated: 0, succeeded: 0, edges, nodes });
    expect(plan.edges.reduce((s, e) => s + e.count, 0)).toBeLessThanOrEqual(MAX_FLOW_DOTS);
    expect(plan.drops.reduce((s, e) => s + e.count, 0)).toBeLessThanOrEqual(MAX_DROP_DOTS);
    expect(plan.edges.every((e) => e.count >= 1 && e.count <= MAX_DOTS_PER_EDGE)).toBe(true);
  });

  it('少ないときは 10 rps で1個、流れていれば最低1個', () => {
    const plan = planDots({ tick: 0, generated: 0, succeeded: 0, edges: { 'a->b': 50, 'b->c': 3 }, nodes: {} });
    expect(plan.edges).toEqual([{ key: 'a->b', count: 5 }, { key: 'b->c', count: 1 }]);
  });
});

describe('負荷の色', () => {
  it('余裕・ギリギリ・あふれ・停止', () => {
    expect(loadLevel(0.5, false, 50)).toBe('ok');
    expect(loadLevel(0.9, false, 90)).toBe('warn');
    expect(loadLevel(1, false, 100)).toBe('warn');
    expect(loadLevel(1.5, false, 150)).toBe('over');
    expect(loadLevel(0, true, 0)).toBe('down');
    expect(loadLevel(0, false, 0)).toBe('idle');
  });
});
