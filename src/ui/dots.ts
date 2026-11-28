// アニメーションで出す点の数を決める。実際のリクエスト数ぶん出すと重いので上限を設ける。
import type { TickResult } from '../sim/types';

export const MAX_FLOW_DOTS = 50;
export const MAX_DROP_DOTS = 12;
/** 1本の線に出す点の上限（短い線が点で埋まらないように） */
export const MAX_DOTS_PER_EDGE = 8;
/** 何 rps で点1個にするか（少ないときの目安） */
const RPS_PER_DOT = 10;

export interface DotPlan {
  edges: { key: string; count: number }[];
  drops: { nodeId: string; count: number }[];
}

export function planDots(tick: TickResult): DotPlan {
  const flows = Object.entries(tick.edges).filter(([, v]) => v > 0.01);
  const want = flows.map(([key, v]) => ({ key, count: Math.min(MAX_DOTS_PER_EDGE, Math.ceil(v / RPS_PER_DOT)) }));
  const totalWant = want.reduce((s, w) => s + w.count, 0);
  const scale = totalWant > MAX_FLOW_DOTS ? MAX_FLOW_DOTS / totalWant : 1;
  let budget = MAX_FLOW_DOTS;
  const edges: DotPlan['edges'] = [];
  // 流れが多い線から順に割り当てる。流れている線には最低1個は出す
  for (const w of [...want].sort((a, b) => b.count - a.count)) {
    if (budget <= 0) break;
    const count = Math.min(budget, Math.max(1, Math.floor(w.count * scale)));
    edges.push({ key: w.key, count });
    budget -= count;
  }

  let dropBudget = MAX_DROP_DOTS;
  const drops: DotPlan['drops'] = [];
  for (const [nodeId, s] of Object.entries(tick.nodes)) {
    const lost = s.dropped + s.deadEnd;
    if (lost < 0.5 || dropBudget <= 0) continue;
    const count = Math.min(dropBudget, 3, Math.ceil(lost / 30));
    drops.push({ nodeId, count });
    dropBudget -= count;
  }
  return { edges, drops };
}

export type LoadLevel = 'idle' | 'ok' | 'warn' | 'over' | 'down';

export function loadLevel(load: number, down: boolean, incoming: number): LoadLevel {
  if (down) return 'down';
  if (incoming <= 0 && load <= 0) return 'idle';
  if (load > 1 + 1e-9) return 'over';
  if (load >= 0.8) return 'warn';
  return 'ok';
}
