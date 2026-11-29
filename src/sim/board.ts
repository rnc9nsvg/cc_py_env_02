// 盤面の操作（置く・つなぐ・消す）。すべて新しい Board を返す純粋関数。
import { ALLOWED_TARGETS, DATA_SIDE, FIXED_PARTS, PARTS, RETRY_FROM, SEND_SIDE } from './parts';
import type { Board, BoardNode, PlaceablePartType, PartType, RetryMode } from './types';

export const GRID_COLS = 4;
export const GRID_ROWS = 6;
export const USER_ID = 'user';

export const edgeKey = (from: string, to: string) => `${from}->${to}`;

export function nodeAt(board: Board, x: number, y: number): BoardNode | undefined {
  return board.nodes.find((n) => n.x === x && n.y === y);
}

export function countParts(board: Board): Partial<Record<PartType, number>> {
  const counts: Partial<Record<PartType, number>> = {};
  for (const n of board.nodes) counts[n.type] = (counts[n.type] ?? 0) + 1;
  return counts;
}

export function monthlyCost(board: Board): number {
  return board.nodes.reduce((sum, n) => sum + PARTS[n.type].monthlyCost, 0);
}

function nextId(board: Board, type: PartType): string {
  let i = 1;
  while (board.nodes.some((n) => n.id === `${type}${i}`)) i++;
  return `${type}${i}`;
}

export function addNode(board: Board, type: PlaceablePartType, x: number, y: number): Board {
  if (x < 0 || y < 0 || x >= GRID_COLS || y >= GRID_ROWS) return board;
  if (nodeAt(board, x, y)) return board;
  return { ...board, nodes: [...board.nodes, { id: nextId(board, type), type, x, y }] };
}

export function removeNode(board: Board, id: string): Board {
  const node = board.nodes.find((n) => n.id === id);
  if (!node || FIXED_PARTS.includes(node.type)) return board;
  return {
    nodes: board.nodes.filter((n) => n.id !== id),
    edges: board.edges.filter((e) => e.from !== id && e.to !== id),
  };
}

export function removeEdge(board: Board, from: string, to: string): Board {
  return { ...board, edges: board.edges.filter((e) => !(e.from === from && e.to === to)) };
}

/** to から辿って from に行けるなら、from→to をつなぐと輪になる */
function reaches(board: Board, start: string, goal: string): boolean {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === goal) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const e of board.edges) if (e.from === cur) stack.push(e.to);
  }
  return false;
}

/** 盤面での名前（外部サービスの「配送会社」など）。なければ部品の名前 */
export const nodeName = (n: BoardNode) => n.name ?? PARTS[n.type].name;

/**
 * 同じものが同じ届け先に2回届くつなぎ方になっていたら、その届け先の名前を返す。
 * 一斉配信（つないだ先の全部に送る）と、Webサーバーの「データ側」「送る側」（両方に送る）で、
 * 分かれた道が同じ届け先（データベース・キャッシュをまとめて1つ、外部サービスは1社ずつ）に着くと二重に届く。
 */
export function duplicateDestination(board: Board): string | null {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const kidsOf = (id: string) => board.edges.filter((e) => e.from === id).map((e) => e.to);
  const memo = new Map<string, Set<string>>();
  const reach = (id: string): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const n = byId.get(id)!;
    const out = new Set<string>();
    if (n.type === 'database' || n.type === 'cache') out.add('data');
    if (n.type === 'external') out.add(n.id);
    for (const k of kidsOf(id)) for (const d of reach(k)) out.add(d);
    memo.set(id, out);
    return out;
  };
  const union = (ids: string[]) => {
    const out = new Set<string>();
    for (const id of ids) for (const d of reach(id)) out.add(d);
    return out;
  };
  for (const n of board.nodes) {
    const kids = kidsOf(n.id);
    let branches: string[][] = [];
    if (n.type === 'pubsub') branches = kids.map((k) => [k]);
    if (n.type === 'webserver') {
      branches = [
        kids.filter((k) => DATA_SIDE.includes(byId.get(k)!.type)),
        kids.filter((k) => SEND_SIDE.includes(byId.get(k)!.type)),
      ];
    }
    const seen = new Set<string>();
    for (const branch of branches) {
      for (const d of union(branch)) {
        if (seen.has(d)) return d === 'data' ? 'データベース・キャッシュ' : nodeName(byId.get(d)!);
        seen.add(d);
      }
    }
  }
  return null;
}

export type ConnectCheck = { ok: true } | { ok: false; reason: string };

export function canConnect(board: Board, from: string, to: string): ConnectCheck {
  const a = board.nodes.find((n) => n.id === from);
  const b = board.nodes.find((n) => n.id === to);
  if (!a || !b) return { ok: false, reason: '部品が見つからない' };
  if (from === to) return { ok: false, reason: '同じ部品どうしはつなげない' };
  if (board.edges.some((e) => e.from === from && e.to === to)) {
    return { ok: false, reason: 'もうつながってるよ' };
  }
  if (!ALLOWED_TARGETS[a.type].includes(b.type)) {
    const targets = ALLOWED_TARGETS[a.type].map((t) => PARTS[t].name);
    return {
      ok: false,
      reason:
        targets.length === 0
          ? `${PARTS[a.type].name}は終点なので、ここから先にはつなげない`
          : `${PARTS[a.type].name}からつなげるのは ${targets.join('・')} だけ`,
    };
  }
  if (reaches(board, to, from)) return { ok: false, reason: '輪っかになるつなぎ方はできない' };
  const dup = duplicateDestination({ ...board, edges: [...board.edges, { from, to }] });
  if (dup) return { ok: false, reason: `同じものが${dup}に2回届いてしまうので、このつなぎ方はできない` };
  return { ok: true };
}

export function addEdge(board: Board, from: string, to: string): Board {
  if (!canConnect(board, from, to).ok) return board;
  return { ...board, edges: [...board.edges, { from, to }] };
}

/** ユーザーが置かれていなければ、上の段に置いた盤面を返す */
export function withUser(board: Board): Board {
  if (board.nodes.some((n) => n.type === 'user')) return board;
  const spot = nodeAt(board, 1, 0) ? { x: 0, y: 0 } : { x: 1, y: 0 };
  return { ...board, nodes: [{ id: USER_ID, type: 'user', ...spot }, ...board.nodes] };
}

/** この線にリトライを設定できるか（Webサーバー・一斉配信 → 外部サービスの線だけ） */
export function canRetry(board: Board, from: string, to: string): boolean {
  const a = board.nodes.find((n) => n.id === from);
  const b = board.nodes.find((n) => n.id === to);
  if (!a || !b || !board.edges.some((e) => e.from === from && e.to === to)) return false;
  return RETRY_FROM.includes(a.type) && b.type === 'external';
}

/** 線のやり直し方を変える。mode が null ならやり直さない */
export function setRetry(board: Board, from: string, to: string, mode: RetryMode | null): Board {
  if (!canRetry(board, from, to)) return board;
  return {
    ...board,
    edges: board.edges.map((e) => {
      if (e.from !== from || e.to !== to) return e;
      const { retry: _old, ...rest } = e;
      return mode ? { ...rest, retry: mode } : rest;
    }),
  };
}
