// 1秒ごとのコマに区切って、リクエストの流れを計算する。UI には依存しない純粋関数。
//
// 考え方（量は小数のまま流す）
// - ユーザーが毎コマ rps ぶんのリクエストを出す
// - 部品は「処理できる量」だけ処理して、つなぎ先に均等に流す。あふれた分は失敗
// - ロードバランサーは、止まっていないつなぎ先にだけ均等に振り分ける
//   （ロードバランサー以外は、止まっている先にもそのまま流してしまう）
// - Webサーバーの先に何もなければ、そこで成功（データが必要なステージでは失敗）
// - Webサーバーがキャッシュにつながっていたら、80% をキャッシュに取りにいき、残り 20% をデータベースに取りにいく
//   （キャッシュアサイド：Webサーバーがまずキャッシュに聞き、なかった分だけ自分でデータベースへ取りにいく）
//   データベースにつながっていなければ、その 20% はデータが見つからず失敗
// - キャッシュとデータベースは終点。届いて処理できたら成功（外部サービスまで届けるステージでは失敗）
// - 外部サービス（よその会社のシステム）も終点。届いて処理できたら成功（データまで届けるステージでは失敗）
// - 障害イベント：fail は止まる、slow は処理できる量が減る。duration があれば、そのコマ数で元に戻る
// - キューはためておいて、後ろの部品がさばける量だけ毎コマ流す。上限を超えたら失敗
// - 最後のコマが終わってもキューに残っている分は失敗
import { CACHE_HIT_RATE, PARTS } from './parts';
import { edgeKey, monthlyCost } from './board';
import type { Board, BoardNode, NodeTickStat, SimResult, Stage, TickResult } from './types';

export function rpsAt(stage: Pick<Stage, 'traffic'>, tick: number): number {
  const { traffic } = stage;
  if (traffic.pattern === 'spike' && traffic.spike) {
    const { start, duration, rps } = traffic.spike;
    if (tick >= start && tick < start + duration) return rps;
  }
  return traffic.rps;
}

interface Effect {
  kind: 'fail' | 'slow';
  from: number;
  /** このコマから元に戻る（Infinity なら戻らない） */
  to: number;
  capacity: number;
}

const active = (ef: Effect, t: number) => ef.from <= t && t < ef.to;
const loadOf = (incoming: number, cap: number) => (cap > 0 ? incoming / cap : incoming > 0 ? Infinity : 0);

/**
 * 障害イベントが当たる部品を決める。同じ種類の中で、上の段・左の列から順に選ぶ。
 * そのとき同じ種類の障害がすでに起きている部品は選ばない。
 */
function pickEffects(board: Board, stage: Pick<Stage, 'events'>): Map<string, Effect[]> {
  const effects = new Map<string, Effect[]>();
  for (const ev of [...stage.events].sort((a, b) => a.tick - b.tick)) {
    const candidates = board.nodes
      .filter((n) => n.type === ev.target && !(effects.get(n.id) ?? []).some((ef) => ef.kind === ev.type && active(ef, ev.tick)))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    for (const n of candidates.slice(0, ev.count)) {
      const list = effects.get(n.id) ?? [];
      list.push({
        kind: ev.type,
        from: ev.tick,
        to: ev.duration !== undefined ? ev.tick + ev.duration : Infinity,
        capacity: ev.capacity ?? 0,
      });
      effects.set(n.id, list);
    }
  }
  return effects;
}

function topoOrder(board: Board): BoardNode[] {
  const indeg = new Map<string, number>(board.nodes.map((n) => [n.id, 0]));
  for (const e of board.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const queue = board.nodes.filter((n) => indeg.get(n.id) === 0);
  const order: BoardNode[] = [];
  while (queue.length) {
    const n = queue.shift()!;
    order.push(n);
    for (const e of board.edges) {
      if (e.from !== n.id) continue;
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) queue.push(byId.get(e.to)!);
    }
  }
  if (order.length !== board.nodes.length) {
    throw new Error('盤面のつながりが輪っかになっている');
  }
  return order;
}

export function simulate(board: Board, stage: Stage): SimResult {
  const order = topoOrder(board);
  const children = new Map<string, string[]>(board.nodes.map((n) => [n.id, []]));
  for (const e of board.edges) children.get(e.from)?.push(e.to);
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const effects = pickEffects(board, stage);
  const needsData = stage.goals.needsData ?? false;
  const needsExternal = stage.goals.needsExternal ?? false;
  const firstEventTick = stage.events.length
    ? Math.min(...stage.events.map((e) => e.tick))
    : null;

  const buffers = new Map<string, number>();
  const ticks: TickResult[] = [];
  let total = 0;
  let succeeded = 0;
  let totalAfter = 0;
  let succeededAfter = 0;

  for (let t = 0; t < stage.traffic.ticks; t++) {
    const isDown = (id: string) => (effects.get(id) ?? []).some((ef) => ef.kind === 'fail' && active(ef, t));
    // そのコマに処理できる量（遅くなっていたら減る）
    const capOf = (id: string): number => {
      const base = PARTS[byId.get(id)!.type].capacity;
      const slow = (effects.get(id) ?? []).filter((ef) => ef.kind === 'slow' && active(ef, t));
      return slow.length ? Math.min(base, ...slow.map((ef) => ef.capacity)) : base;
    };

    // その部品がこのコマで受け止められる量（キューが流す量を決めるのに使う）
    const effCap = (id: string): number => {
      const n = byId.get(id)!;
      if (isDown(id)) return 0;
      if (n.type === 'loadbalancer') {
        const sum = (children.get(id) ?? []).reduce((s, c) => s + effCap(c), 0);
        return Math.min(capOf(id), sum);
      }
      if (n.type === 'queue') return PARTS.queue.capacity - (buffers.get(id) ?? 0);
      return capOf(id);
    };

    const inbox = new Map<string, number>();
    const edges: Record<string, number> = {};
    const nodes: Record<string, NodeTickStat> = {};
    const generated = rpsAt(stage, t);
    let tickSucceeded = 0;

    const send = (from: string, amount: number, targets: string[]) => {
      if (targets.length === 0 || amount <= 0) return;
      const share = amount / targets.length;
      for (const to of targets) {
        inbox.set(to, (inbox.get(to) ?? 0) + share);
        edges[edgeKey(from, to)] = (edges[edgeKey(from, to)] ?? 0) + share;
      }
    };

    for (const n of order) {
      const incoming = n.type === 'user' ? generated : (inbox.get(n.id) ?? 0);
      const kids = children.get(n.id) ?? [];
      const cap = capOf(n.id);
      const stat: NodeTickStat = {
        incoming,
        processed: 0,
        dropped: 0,
        deadEnd: 0,
        load: 0,
        down: isDown(n.id),
      };
      nodes[n.id] = stat;

      if (stat.down) {
        stat.dropped = incoming;
        stat.load = incoming > 0 ? Infinity : 0;
        continue;
      }

      switch (n.type) {
        case 'user': {
          stat.processed = incoming;
          if (kids.length === 0) stat.deadEnd = incoming;
          send(n.id, incoming, kids);
          break;
        }
        case 'loadbalancer': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          const alive = kids.filter((k) => !isDown(k));
          if (alive.length === 0) stat.deadEnd = stat.processed;
          send(n.id, stat.processed, alive);
          break;
        }
        case 'webserver': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          const caches = kids.filter((k) => byId.get(k)!.type === 'cache');
          const others = kids.filter((k) => byId.get(k)!.type !== 'cache');
          if (kids.length === 0) {
            if (needsData || needsExternal) stat.deadEnd = stat.processed;
            else tickSucceeded += stat.processed;
          } else if (caches.length === 0) {
            send(n.id, stat.processed, others);
          } else {
            const hits = stat.processed * CACHE_HIT_RATE;
            const misses = stat.processed - hits;
            send(n.id, hits, caches);
            if (others.length === 0) stat.deadEnd = misses;
            else send(n.id, misses, others);
          }
          break;
        }
        case 'cache':
        case 'database':
        case 'external': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          // 届け先がちがう（データが必要なのに外部サービスに届いた、またはその逆）なら失敗
          const wrong = n.type === 'external' ? needsData : needsExternal;
          if (wrong) stat.deadEnd = stat.processed;
          else tickSucceeded += stat.processed;
          break;
        }
        case 'queue': {
          // 先に後ろへ流せるだけ流して、それでもためきれない分があふれる
          let buf = (buffers.get(n.id) ?? 0) + incoming;
          const outCap = kids.reduce((s, k) => s + effCap(k), 0);
          const out = Math.min(buf, outCap);
          buf -= out;
          if (buf > cap) {
            stat.dropped = buf - cap;
            buf = cap;
          }
          buffers.set(n.id, buf);
          stat.processed = out;
          stat.buffer = buf;
          stat.load = buf / cap;
          send(n.id, out, kids);
          break;
        }
      }
    }

    total += generated;
    succeeded += tickSucceeded;
    if (firstEventTick !== null && t >= firstEventTick) {
      totalAfter += generated;
      succeededAfter += tickSucceeded;
    }
    ticks.push({ tick: t, generated, succeeded: tickSucceeded, nodes, edges });
  }

  const leftInQueue = [...buffers.values()].reduce((s, v) => s + v, 0);
  return {
    ticks,
    total,
    succeeded,
    failed: total - succeeded,
    successRate: total > 0 ? succeeded / total : 0,
    successRateAfterFailure: firstEventTick === null ? null : totalAfter > 0 ? succeededAfter / totalAfter : 0,
    leftInQueue,
    monthlyCost: monthlyCost(board),
  };
}
