// 盤面を SVG で描く。タップ（クリック）だけで操作する。ドラッグは使わない。
import { PARTS, RETRY_INFO } from '../sim/parts';
import { GRID_COLS, GRID_ROWS, edgeKey } from '../sim/board';
import type { Board, NodeTickStat, TickResult } from '../sim/types';
import { loadLevel, planDots } from './dots';

export const CELL = 80;
const NODE = 62;

export type Selection = { kind: 'node'; id: string } | { kind: 'edge'; from: string; to: string } | null;

export interface Playback {
  tick: TickResult;
  /** そのコマの中でどこまで進んだか（0〜1） */
  progress: number;
}

interface Props {
  board: Board;
  selection: Selection;
  placing: boolean;
  playback: Playback | null;
  /** 再生が終わったあとに残す、各部品のいちばん高かった負荷 */
  peak: Record<string, NodeTickStat> | null;
  onCell: (x: number, y: number) => void;
  onNode: (id: string) => void;
  onEdge: (from: string, to: string) => void;
}

const center = (x: number, y: number) => ({ cx: x * CELL + CELL / 2, cy: y * CELL + CELL / 2 });

export function BoardView({ board, selection, placing, playback, peak, onCell, onNode, onEdge }: Props) {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const occupied = new Set(board.nodes.map((n) => `${n.x},${n.y}`));
  const interactive = playback === null;
  const stats = playback?.tick.nodes ?? peak;
  const plan = playback ? planDots(playback.tick) : null;

  const edgeGeom = (from: string, to: string) => {
    const a = byId.get(from)!;
    const b = byId.get(to)!;
    const p = center(a.x, a.y);
    const q = center(b.x, b.y);
    const dx = q.cx - p.cx;
    const dy = q.cy - p.cy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    // 四角の縁から縁まで線を引く
    const r = NODE / 2 / Math.max(Math.abs(ux), Math.abs(uy));
    return { x1: p.cx + ux * r, y1: p.cy + uy * r, x2: q.cx - ux * (r + 4), y2: q.cy - uy * (r + 4) };
  };

  const cells = [];
  for (let y = 0; y < GRID_ROWS; y++) {
    for (let x = 0; x < GRID_COLS; x++) {
      const empty = !occupied.has(`${x},${y}`);
      cells.push(
        <g key={`c${x},${y}`} onClick={interactive ? () => onCell(x, y) : undefined} className="cell">
          <rect x={x * CELL + 3} y={y * CELL + 3} width={CELL - 6} height={CELL - 6} rx={10}
            className={placing && empty ? 'cell-bg cell-target' : 'cell-bg'} />
          {placing && empty && (
            <text x={x * CELL + CELL / 2} y={y * CELL + CELL / 2 + 8} textAnchor="middle" className="cell-plus">+</text>
          )}
        </g>,
      );
    }
  }

  return (
    <svg className="board" viewBox={`0 0 ${GRID_COLS * CELL} ${GRID_ROWS * CELL}`} role="application" aria-label="盤面">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="arrow-head" />
        </marker>
        <marker id="arrow-sel" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="arrow-head-sel" />
        </marker>
      </defs>

      {cells}

      {board.edges.map((e) => {
        const g = edgeGeom(e.from, e.to);
        const sel = selection?.kind === 'edge' && selection.from === e.from && selection.to === e.to;
        return (
          <g key={edgeKey(e.from, e.to)} onClick={interactive ? () => onEdge(e.from, e.to) : undefined} className="edge">
            <line {...g} className="edge-hit" />
            <line {...g} className={sel ? 'edge-line edge-sel' : 'edge-line'} markerEnd={sel ? 'url(#arrow-sel)' : 'url(#arrow)'} />
            {e.retry && (
              <text x={(g.x1 + g.x2) / 2 + 6} y={(g.y1 + g.y2) / 2 + 4} className="edge-retry">{RETRY_INFO[e.retry].mark}</text>
            )}
          </g>
        );
      })}

      {board.nodes.map((n) => {
        const { cx, cy } = center(n.x, n.y);
        const spec = PARTS[n.type];
        // 外部サービスに名前（配送会社など）があれば、部品の名前の代わりに出す
        const label = n.name ? [n.name] : spec.label;
        const s = stats?.[n.id];
        const level = s ? loadLevel(s.load, s.down, s.incoming) : 'idle';
        const sel = selection?.kind === 'node' && selection.id === n.id;
        return (
          <g key={n.id} onClick={interactive ? () => onNode(n.id) : undefined} className={`node lvl-${level}${sel ? ' node-sel' : ''}`}>
            <rect x={cx - NODE / 2} y={cy - NODE / 2} width={NODE} height={NODE} rx={12} className="node-bg" />
            <text x={cx} y={cy - 6} textAnchor="middle" className="node-icon">{spec.icon}</text>
            {label.map((line, i) => (
              <text key={i} x={cx} y={cy + 12 + i * 11 - (label.length - 1) * 4} textAnchor="middle"
                className={line.length > 4 ? 'node-label node-label-long' : 'node-label'}>
                {line}
              </text>
            ))}
            {s?.down && <text x={cx + NODE / 2 - 8} y={cy - NODE / 2 + 14} textAnchor="middle" className="node-down">✖</text>}
            {n.limit !== undefined && !(s?.buffer) && (
              <text x={cx} y={cy + NODE / 2 - 3} textAnchor="middle" className="node-limit">{n.limit}件/秒まで</text>
            )}
            {s?.buffer !== undefined && s.buffer > 0.5 && (
              <text x={cx} y={cy + NODE / 2 - 3} textAnchor="middle" className="node-buffer">{Math.round(s.buffer)}件待ち</text>
            )}
          </g>
        );
      })}

      {plan && playback && (
        <g pointerEvents="none">
          {plan.edges.map(({ key, count }) => {
            const [from, to] = key.split('->');
            if (!byId.has(from) || !byId.has(to)) return null;
            const g = edgeGeom(from, to);
            return Array.from({ length: count }, (_, i) => {
              const t = (i / count + playback.progress) % 1;
              return <circle key={`${key}${i}`} cx={g.x1 + (g.x2 - g.x1) * t} cy={g.y1 + (g.y2 - g.y1) * t} r={3.2} className="dot" />;
            });
          })}
          {plan.drops.map(({ nodeId, count }) => {
            const n = byId.get(nodeId);
            if (!n) return null;
            const { cx, cy } = center(n.x, n.y);
            return Array.from({ length: count }, (_, i) => {
              const t = (playback.progress + i / count) % 1;
              return (
                <circle key={`d${nodeId}${i}`} cx={cx + NODE / 2 + 4 + i * 3} cy={cy - 10 + t * 34} r={3.2}
                  className="dot-drop" opacity={1 - t} />
              );
            });
          })}
        </g>
      )}
    </svg>
  );
}
