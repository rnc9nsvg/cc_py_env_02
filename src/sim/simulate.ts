// 1秒ごとのコマに区切って、リクエストの流れを計算する。UI には依存しない純粋関数。
//
// 考え方（量は小数のまま流す）
// - ユーザーが毎コマ rps ぶんのリクエストを出す
// - 部品は「処理できる量」だけ処理して、つなぎ先に均等に流す。あふれた分は失敗
// - ロードバランサーは、止まっていないつなぎ先にだけ均等に振り分ける
//   （ロードバランサー以外は、止まっている先にもそのまま流してしまう）
// - Webサーバーのつなぎ先は「データ側」（キャッシュ・データベース）と「送る側」（外部サービス・キュー・一斉配信）に分かれる。
//   両方につながっていたら、両方に全部流す（保存して、よそにも伝える）。同じ側の中では均等に分ける
// - Webサーバーの先に何もなければ、そこで成功（届け先が決まっているステージでは失敗）
// - Webサーバーがキャッシュにつながっていたら、80% をキャッシュに取りにいき、残り 20% をデータベースに取りにいく
//   （キャッシュアサイド：Webサーバーがまずキャッシュに聞き、なかった分だけ自分でデータベースへ取りにいく）
//   データベースにつながっていなければ、その 20% はデータが見つからず失敗
// - 一斉配信（Pub/Sub）は、つないだ先の全部に同じ量を流す（コピー）。ためる場所はない
// - キャッシュ・データベース・外部サービスは終点。届け先に入っていれば成功、入っていなければ失敗
// - リクエストは「読む」と「書く」に分かれる（traffic.writeRatio。書かなければ全部「読む」）
//   書く → データベース（本体）だけ。本体につながっていなければ失敗
//   読む → キャッシュがあれば8割はキャッシュ。残りは、リードレプリカがあればレプリカへ、なければ本体へ
// - リードレプリカは、データベースからコピーの線がつながっていなければ中身がないので、届いた分は失敗。
//   コピーの線には、本体が受け付けた「書く」の量を点として流す（コピーはレプリカの処理量を使わない）
// - 届け先が複数あるステージでは、届け先ごとに届いた量を数えて、いちばん少ないものを成功の量にする（ざっくりした計算）
// - 障害イベント：fail は止まる、slow は処理できる量が減る。duration があれば、そのコマ数で元に戻る
// - キューはためておいて、後ろの部品がこのコマにまだ受け取れる量だけ流す。上限を超えたら失敗
//   （ほかから届く分を先に数えるため、キューはほかの部品より後に計算する）
// - 最後のコマが終わってもキューに残っている分は失敗
// - 外部サービスは、ステージで受け付け上限（レート制限）を決められる。超えた分は断られる
// - Webサーバー・一斉配信 → 外部サービスの線にリトライを設定すると、断られた分をあとのコマでもう一度送る
//   （すぐ：1・1・1コマ後 ／ 間をあけて：1・2・4コマ後。3回までで、だめなら失敗。やり直しはWebサーバーの処理量を使わない）
//   断られた量は、外部サービスに届いた量のうちあふれた割合を、どの線から来た分にも同じだけかける
// - 最後のコマが終わってもやり直し待ちの分は失敗
import { CACHE_HIT_RATE, DATA_SIDE, MAX_RETRIES, PARTS, RETRY_DELAYS, SEND_SIDE } from './parts';
import { edgeKey, monthlyCost } from './board';
import type { Board, BoardNode, Goals, NodeTickStat, PartType, RetryMode, SimResult, Stage, TickResult } from './types';

/**
 * そのステージで「届いたら成功」になる届け先の一覧。
 * "data"：データベースかキャッシュ ／ "external"：どの外部サービスでもいい ／ 外部サービスの id ／ "any"：どこでもいい
 */
export function requiredDestinations(goals: Goals): string[] {
  if (goals.destinations && goals.destinations.length > 0) return goals.destinations;
  if (goals.needsData) return ['data'];
  if (goals.needsExternal) return ['external'];
  return ['any'];
}

/** 終点に届いたとき、どの届け先に数えられるか */
function destinationKeys(node: BoardNode): string[] {
  if (node.type === 'database' || node.type === 'cache' || node.type === 'replica') return ['data', 'any'];
  if (node.type === 'external') return ['external', node.id, 'any'];
  return ['any'];
}

const isType = (types: PartType[]) => (t: PartType) => types.includes(t);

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
      .filter((n) => n.type === ev.target && (ev.targetId === undefined || n.id === ev.targetId))
      .filter((n) => !(effects.get(n.id) ?? []).some((ef) => ef.kind === ev.type && active(ef, ev.tick)))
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

/**
 * 上流から順に並べる。計算できる部品が複数あるときは、キューを後回しにする。
 * キューが流す量を決めるときに、ほかの部品から相手に届く分を先に数えておくため。
 */
function topoOrder(board: Board): BoardNode[] {
  const indeg = new Map<string, number>(board.nodes.map((n) => [n.id, 0]));
  for (const e of board.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const queue = board.nodes.filter((n) => indeg.get(n.id) === 0);
  const order: BoardNode[] = [];
  while (queue.length) {
    const pick = queue.findIndex((q) => q.type !== 'queue');
    const n = queue.splice(pick === -1 ? 0 : pick, 1)[0];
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
  const required = requiredDestinations(stage.goals);
  const writeRatio = stage.traffic.writeRatio ?? 0;
  // コピー元（データベース）とつながっているリードレプリカ
  const copied = new Set(board.edges.filter((e) => byId.get(e.from)?.type === 'database').map((e) => e.to));
  const delivered = new Map<string, number>(required.map((k) => [k, 0]));
  const deliveredAfter = new Map<string, number>(required.map((k) => [k, 0]));
  const firstEventTick = stage.events.length
    ? Math.min(...stage.events.map((e) => e.tick))
    : null;

  const buffers = new Map<string, number>();
  // リトライを設定した線と、やり直し待ちの分（線ごと・送るコマごと）
  const retryOf = new Map<string, RetryMode>(board.edges.filter((e) => e.retry).map((e) => [edgeKey(e.from, e.to), e.retry!]));
  type Try = { attempt: number; amount: number };
  const pending = new Map<string, Map<number, Try[]>>();
  const ticks: TickResult[] = [];
  let total = 0;
  let totalAfter = 0;

  for (let t = 0; t < stage.traffic.ticks; t++) {
    const isDown = (id: string) => (effects.get(id) ?? []).some((ef) => ef.kind === 'fail' && active(ef, t));
    // そのコマに処理できる量（遅くなっていたら減る）
    const capOf = (id: string): number => {
      const node = byId.get(id)!;
      const base = node.limit ?? PARTS[node.type].capacity;
      const slow = (effects.get(id) ?? []).filter((ef) => ef.kind === 'slow' && active(ef, t));
      return slow.length ? Math.min(base, ...slow.map((ef) => ef.capacity)) : base;
    };

    const inbox = new Map<string, number>();
    const inboxOf = (id: string) => inbox.get(id) ?? 0;

    // その部品がこのコマにまだ受け止められる量（キューが流す量を決めるのに使う）。
    // ほかの部品からすでに届いている分は引く
    const effCap = (id: string): number => {
      const n = byId.get(id)!;
      if (isDown(id)) return 0;
      if (n.type === 'loadbalancer') {
        const sum = (children.get(id) ?? []).reduce((s, c) => s + effCap(c), 0);
        return Math.max(0, Math.min(capOf(id) - inboxOf(id), sum));
      }
      if (n.type === 'queue') return Math.max(0, PARTS.queue.capacity - (buffers.get(id) ?? 0) - inboxOf(id));
      return Math.max(0, capOf(id) - inboxOf(id));
    };

    const edges: Record<string, number> = {};
    // データベースに届いた「書く」の量（コピーの線に流す量を決めるのに使う）
    const writesIn = new Map<string, number>();
    const nodes: Record<string, NodeTickStat> = {};
    const generated = rpsAt(stage, t);
    const tickDelivered = new Map<string, number>(required.map((k) => [k, 0]));
    /** 終点に届いた分を、届け先ごとに数える。届け先に入っていなければ失敗 */
    const arrive = (node: BoardNode, amount: number, stat: NodeTickStat) => {
      const keys = destinationKeys(node).filter((k) => tickDelivered.has(k));
      if (keys.length === 0) {
        stat.deadEnd += amount;
        return;
      }
      for (const k of keys) tickDelivered.set(k, tickDelivered.get(k)! + amount);
    };

    // このコマにリトライつきの線で送った分（何回目の送信か、を覚えておく）
    const tries = new Map<string, { to: string; list: Try[] }>();
    const push = (from: string, to: string, amount: number, attempt: number) => {
      const key = edgeKey(from, to);
      inbox.set(to, (inbox.get(to) ?? 0) + amount);
      edges[key] = (edges[key] ?? 0) + amount;
      if (retryOf.has(key)) {
        const entry = tries.get(key) ?? { to, list: [] };
        entry.list.push({ attempt, amount });
        tries.set(key, entry);
      }
    };
    const send = (from: string, amount: number, targets: string[]) => {
      if (targets.length === 0 || amount <= 0) return;
      const share = amount / targets.length;
      for (const to of targets) push(from, to, share, 0);
    };
    /** このコマにやり直す分を送る。送る側が止まっていたら、その分は失敗 */
    const resend = (n: BoardNode, kids: string[], stat: NodeTickStat) => {
      for (const k of kids) {
        const byTick = pending.get(edgeKey(n.id, k));
        const due = byTick?.get(t);
        if (!due) continue;
        byTick!.delete(t);
        for (const d of due) {
          if (stat.down) stat.dropped += d.amount;
          else push(n.id, k, d.amount, d.attempt);
        }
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
        resend(n, kids, stat);
        continue;
      }
      resend(n, kids, stat);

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
          const typeOf = (k: string) => byId.get(k)!.type;
          const dataKids = kids.filter((k) => isType(DATA_SIDE)(typeOf(k)));
          const sendKids = kids.filter((k) => isType(SEND_SIDE)(typeOf(k)));
          if (kids.length === 0) {
            arrive(n, stat.processed, stat);
            break;
          }
          // データ側：書くのは本体へ。読むのは、キャッシュがあれば8割をキャッシュ、残りをレプリカ（なければ本体）へ
          if (dataKids.length > 0) {
            const caches = dataKids.filter((k) => typeOf(k) === 'cache');
            const dbs = dataKids.filter((k) => typeOf(k) === 'database');
            const replicas = dataKids.filter((k) => typeOf(k) === 'replica');
            const writes = stat.processed * writeRatio;
            let reads = stat.processed - writes;
            if (writes > 0) {
              if (dbs.length === 0) stat.deadEnd += writes;
              else {
                send(n.id, writes, dbs);
                for (const d of dbs) writesIn.set(d, (writesIn.get(d) ?? 0) + writes / dbs.length);
              }
            }
            if (caches.length > 0) {
              const hits = reads * CACHE_HIT_RATE;
              send(n.id, hits, caches);
              reads -= hits;
            }
            const readTargets = replicas.length > 0 ? replicas : dbs;
            if (readTargets.length === 0) stat.deadEnd += reads;
            else send(n.id, reads, readTargets);
          }
          // 送る側：データ側とは別に、全部を流す
          if (sendKids.length > 0) send(n.id, stat.processed, sendKids);
          break;
        }
        case 'pubsub': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          if (kids.length === 0) stat.deadEnd = stat.processed;
          // つないだ先の全部に、同じ量を1つずつ送る
          for (const k of kids) send(n.id, stat.processed, [k]);
          break;
        }
        case 'cache':
        case 'database':
        case 'external': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          arrive(n, stat.processed, stat);
          // データベースは、受け付けた「書く」をリードレプリカにコピーする（点を流すだけで、レプリカの処理量は使わない）
          if (n.type === 'database' && incoming > 0) {
            const copiedWrites = stat.processed * ((writesIn.get(n.id) ?? 0) / incoming);
            for (const k of kids) if (copiedWrites > 0) edges[edgeKey(n.id, k)] = (edges[edgeKey(n.id, k)] ?? 0) + copiedWrites;
          }
          break;
        }
        case 'replica': {
          stat.processed = Math.min(incoming, cap);
          stat.dropped = incoming - stat.processed;
          stat.load = loadOf(incoming, cap);
          // コピー元がなければ中身が空なので、読んでも見つからずに失敗
          if (!copied.has(n.id)) stat.deadEnd += stat.processed;
          else arrive(n, stat.processed, stat);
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

    // 外部サービスで断られた分を、あとのコマのやり直しに回す
    for (const [key, { to, list }] of tries) {
      const st = nodes[to];
      const rejectedRate = st && st.incoming > 0 ? st.dropped / st.incoming : 0;
      if (rejectedRate <= 0) continue;
      const mode = retryOf.get(key)!;
      for (const c of list) {
        const rejected = c.amount * rejectedRate;
        if (rejected <= 1e-9 || c.attempt >= MAX_RETRIES) continue;
        const due = t + RETRY_DELAYS[mode][c.attempt];
        const byTick = pending.get(key) ?? new Map<number, Try[]>();
        byTick.set(due, [...(byTick.get(due) ?? []), { attempt: c.attempt + 1, amount: rejected }]);
        pending.set(key, byTick);
      }
    }

    const after = firstEventTick !== null && t >= firstEventTick;
    total += generated;
    if (after) totalAfter += generated;
    for (const [k, v] of tickDelivered) {
      delivered.set(k, delivered.get(k)! + v);
      if (after) deliveredAfter.set(k, deliveredAfter.get(k)! + v);
    }
    ticks.push({ tick: t, generated, succeeded: Math.min(...tickDelivered.values()), nodes, edges });
  }

  // 届け先が複数あれば、いちばん届かなかった届け先の量を成功の量にする。
  // 同じ届け先に2回届くつなぎ方は board.ts で止めているので、全リクエストの量は超えないはずだが、念のため上限をかける
  const succeeded = Math.min(total, ...delivered.values());
  const succeededAfter = Math.min(totalAfter, ...deliveredAfter.values());
  const leftInQueue = [...buffers.values()].reduce((s, v) => s + v, 0);
  let leftInRetry = 0;
  for (const byTick of pending.values()) for (const list of byTick.values()) for (const d of list) leftInRetry += d.amount;
  return {
    ticks,
    total,
    succeeded,
    failed: total - succeeded,
    successRate: total > 0 ? succeeded / total : 0,
    successRateAfterFailure: firstEventTick === null ? null : totalAfter > 0 ? succeededAfter / totalAfter : 0,
    deliveries: required.map((key) => {
      const v = delivered.get(key)!;
      return { key, delivered: v, rate: total > 0 ? Math.min(1, v / total) : 0 };
    }),
    leftInQueue,
    leftInRetry,
    monthlyCost: monthlyCost(board),
  };
}
