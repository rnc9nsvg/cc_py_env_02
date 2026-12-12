// ステージ JSON を読み込んで、形が正しいか確かめる。
// 間違っていたら、どのファイルのどこがおかしいかをエラーで知らせる。
import { FIXED_PARTS, PARTS, PLACEABLE_PARTS, RETRY_MODES } from '../sim/parts';
import { GRID_COLS, GRID_ROWS, canConnect, canRetry, countParts, withUser } from '../sim/board';
import type { Board, PartType, Stage } from '../sim/types';

/** 障害イベントの対象・解説カードにできる部品（ユーザー以外） */
const EVENT_TARGETS: string[] = [...PLACEABLE_PARTS, 'external'];

function fail(where: string, msg: string): never {
  throw new Error(`ステージ ${where}: ${msg}`);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function parseBoard(raw: unknown, where: string): Board {
  const b = (raw ?? {}) as { nodes?: unknown; edges?: unknown };
  // prePlaced: [] と書いてもいいように、配列なら空の盤面として扱う
  if (Array.isArray(raw) && raw.length === 0) return withUser({ nodes: [], edges: [] });
  if (!Array.isArray(b.nodes)) fail(where, 'nodes が配列になっていない');
  const nodes = b.nodes.map((n: any, i: number) => {
    if (!isStr(n?.id)) fail(where, `nodes[${i}].id がない`);
    if (!(n.type in PARTS)) fail(where, `nodes[${i}].type「${n.type}」は知らない部品`);
    if (!isNum(n.x) || !isNum(n.y) || n.x < 0 || n.y < 0 || n.x >= GRID_COLS || n.y >= GRID_ROWS) {
      fail(where, `nodes[${i}] の位置 (${n.x}, ${n.y}) が盤面の外`);
    }
    if (n.name !== undefined && !isStr(n.name)) fail(where, `nodes[${i}].name は文字で書く`);
    if (n.limit !== undefined && (n.type !== 'external' || !isNum(n.limit) || n.limit <= 0)) {
      fail(where, `nodes[${i}].limit（受け付け上限）は、外部サービスにだけ1以上の数で書く`);
    }
    const node: Board['nodes'][number] = { id: n.id as string, type: n.type as PartType, x: n.x as number, y: n.y as number };
    if (isStr(n.name)) node.name = n.name;
    if (isNum(n.limit)) node.limit = n.limit;
    return node;
  });
  const ids = new Set<string>();
  const cells = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) fail(where, `id「${n.id}」がかぶっている`);
    if (cells.has(`${n.x},${n.y}`)) fail(where, `(${n.x}, ${n.y}) に部品が2つある`);
    ids.add(n.id);
    cells.add(`${n.x},${n.y}`);
  }
  let board: Board = withUser({ nodes, edges: [] });
  const edges = Array.isArray(b.edges) ? b.edges : [];
  for (const [i, e] of edges.entries()) {
    const [from, to] = Array.isArray(e) ? e : [e?.from, e?.to];
    const retry = Array.isArray(e) ? undefined : e?.retry;
    const check = canConnect(board, from, to);
    if (!check.ok) fail(where, `edges[${i}] ${from}→${to}: ${check.reason}`);
    board = { ...board, edges: [...board.edges, retry === undefined ? { from, to } : { from, to, retry }] };
    if (retry !== undefined) {
      if (!RETRY_MODES.includes(retry)) fail(where, `edges[${i}].retry は immediate か backoff`);
      if (!canRetry(board, from, to)) fail(where, `edges[${i}] ${from}→${to}: リトライを設定できるのは、Webサーバー・一斉配信 → 外部サービスの線だけ`);
    }
  }
  return board;
}

/**
 * 保存してあった組みかけの盤面を、今のステージで使えるか確かめて返す。使えなければ null。
 * ステージの JSON をあとで直すと、保存した盤面と合わなくなることがあるので、次を確かめる。
 * - 盤面の形が正しい（parseBoard と同じチェック）
 * - 最初から置いてある消せない部品（ユーザー・外部サービス）が、ステージと同じ場所・同じ設定
 * - 置いた部品の数が、そのステージで置ける数を超えていない
 * - 線のやり直し方が、そのステージで使えるものだけ
 */
export function restoreBoard(raw: unknown, stage: Stage): Board | null {
  if (raw === null || raw === undefined) return null;
  let board: Board;
  try {
    board = parseBoard(raw, `${stage.id} の保存した盤面`);
  } catch {
    return null;
  }
  const fixedKey = (b: Board) =>
    JSON.stringify(
      b.nodes
        .filter((n) => FIXED_PARTS.includes(n.type))
        .map((n) => [n.id, n.type, n.x, n.y, n.name ?? null, n.limit ?? null])
        .sort((a, c) => String(a[0]).localeCompare(String(c[0]))),
    );
  if (fixedKey(board) !== fixedKey(stage.prePlaced)) return null;
  const counts = countParts(board);
  const preCounts = countParts(stage.prePlaced);
  for (const t of PLACEABLE_PARTS) {
    // 最初から置いてある部品が置ける数より多いステージもあるので、多いほうを上限にする
    const max = Math.max(stage.availableParts[t] ?? 0, preCounts[t] ?? 0);
    if ((counts[t] ?? 0) > max) return null;
  }
  const retryModes = stage.retryModes ?? [];
  if (board.edges.some((e) => e.retry !== undefined && !retryModes.includes(e.retry))) return null;
  return board;
}

export function parseStage(raw: any, file: string): Stage {
  const where = raw?.id ?? file;
  if (!isStr(raw?.id)) fail(file, 'id がない');
  if (![1, 2, 3, 4].includes(raw.chapter)) fail(where, 'chapter は 1〜4');
  if (!isStr(raw.title)) fail(where, 'title がない');
  if (!isStr(raw.story)) fail(where, 'story がない');

  const t = raw.traffic;
  if (!isNum(t?.rps) || !isNum(t?.ticks) || t.ticks <= 0) fail(where, 'traffic の rps / ticks がおかしい');
  if (t.pattern !== 'constant' && t.pattern !== 'spike') fail(where, 'traffic.pattern は constant か spike');
  if (t.writeRatio !== undefined && (!isNum(t.writeRatio) || t.writeRatio < 0 || t.writeRatio > 1)) {
    fail(where, 'traffic.writeRatio（書くの割合）は0〜1の数');
  }
  if (t.pattern === 'spike' && (!isNum(t.spike?.start) || !isNum(t.spike?.duration) || !isNum(t.spike?.rps))) {
    fail(where, 'spike のときは traffic.spike に start / duration / rps を書く');
  }

  const events = Array.isArray(raw.events) ? raw.events : [];
  for (const [i, ev] of events.entries()) {
    if ((ev.type !== 'fail' && ev.type !== 'slow') || !isNum(ev.tick) || !isNum(ev.count) || !EVENT_TARGETS.includes(ev.target)) {
      fail(where, `events[${i}] がおかしい（type は fail か slow、target は部品の種類）`);
    }
    if (ev.duration !== undefined && (!isNum(ev.duration) || ev.duration <= 0)) fail(where, `events[${i}].duration は1以上の数`);
    if (ev.type === 'slow' && (!isNum(ev.capacity) || ev.capacity < 0)) fail(where, `events[${i}] は slow なので capacity（遅くなったときに1秒で処理できる量）を書く`);
  }

  const parts = raw.availableParts ?? {};
  for (const [k, v] of Object.entries(parts)) {
    if (!PLACEABLE_PARTS.includes(k as any) || !isNum(v)) fail(where, `availableParts.${k} がおかしい`);
  }

  const g = raw.goals;
  if (!isNum(g?.successRate)) fail(where, 'goals.successRate がない');
  if (g.destinations !== undefined) {
    if (!Array.isArray(g.destinations) || g.destinations.length === 0 || !g.destinations.every(isStr)) {
      fail(where, 'goals.destinations は届け先（"data" か外部サービスの id）を1つ以上並べる');
    }
    if (g.needsData || g.needsExternal) fail(where, 'goals.destinations と needsData / needsExternal は一緒に書かない');
    if (new Set(g.destinations).size !== g.destinations.length) fail(where, 'goals.destinations に同じ届け先が2回ある');
  }

  const q = raw.quiz;
  if (!isStr(q?.question) || !Array.isArray(q.choices) || q.choices.length !== 3 || !isNum(q.answer) || !isStr(q.explanation)) {
    fail(where, 'quiz は question / choices(3つ) / answer / explanation を書く');
  }
  if (q.answer < 0 || q.answer >= q.choices.length) fail(where, 'quiz.answer が選択肢の範囲外');

  if (raw.unlockCard !== null && raw.unlockCard !== undefined) {
    const c = raw.unlockCard;
    // part を書かなければ、部品ではなく考え方のカード（リトライなど）
    if ((c.part !== undefined && !EVENT_TARGETS.includes(c.part)) || !isStr(c.title) || !isStr(c.body)) fail(where, 'unlockCard がおかしい');
  }

  const retryModes = raw.retryModes ?? [];
  if (!Array.isArray(retryModes) || !retryModes.every((m: unknown) => RETRY_MODES.includes(m as any))) {
    fail(where, 'retryModes は immediate / backoff を並べる');
  }

  const prePlaced = parseBoard(raw.prePlaced ?? [], where);
  if (g.needsExternal && !prePlaced.nodes.some((n) => n.type === 'external')) {
    fail(where, 'goals.needsExternal のときは prePlaced に外部サービス（external）を置く');
  }
  for (const d of g.destinations ?? []) {
    if (d !== 'data' && !prePlaced.nodes.some((n) => n.id === d && n.type === 'external')) {
      fail(where, `goals.destinations の「${d}」は "data" か、prePlaced に置いた外部サービスの id にする`);
    }
  }
  for (const e of prePlaced.edges) {
    if (e.retry && !retryModes.includes(e.retry)) fail(where, `prePlaced の線 ${e.from}→${e.to} の retry「${e.retry}」が retryModes に入っていない`);
  }
  for (const [i, ev] of events.entries()) {
    if (ev.targetId !== undefined && !prePlaced.nodes.some((n) => n.id === ev.targetId && n.type === ev.target)) {
      fail(where, `events[${i}].targetId「${ev.targetId}」は、prePlaced に置いた ${ev.target} の id にする`);
    }
  }
  // 届け先を決めていないステージ（どこに届いても成功）で、1つのリクエストが2か所に分かれて届くと、成功を2回数えてしまう。
  // そうなる部品の組み合わせ（一斉配信、またはデータ側と送る側の両方）が使えるなら、届け先を決めてもらう
  if (!g.needsData && !g.needsExternal && !g.destinations) {
    const has = (t: PartType) => (parts[t] ?? 0) > 0 || prePlaced.nodes.some((n) => n.type === t);
    const dataSide = has('database') || has('cache') || has('replica');
    const sendSide = has('external') || has('queue') || has('pubsub');
    if (has('pubsub') || (dataSide && sendSide)) {
      fail(where, '一斉配信や、データ側と送る側の両方の部品が使えるステージでは、goals に届け先（needsData / needsExternal / destinations）を書く');
    }
  }

  return {
    id: raw.id,
    chapter: raw.chapter,
    title: raw.title,
    story: raw.story,
    traffic: t,
    events,
    availableParts: parts,
    prePlaced,
    goals: g,
    unlockCard: raw.unlockCard ?? null,
    ...(retryModes.length > 0 ? { retryModes } : {}),
    hint: isStr(raw.hint) ? raw.hint : undefined,
    quiz: q,
  };
}

/** "1-2" と "1-10" を数字として並べる */
export function compareStageId(a: string, b: string): number {
  const pa = a.split('-').map(Number);
  const pb = b.split('-').map(Number);
  return pa[0] - pb[0] || pa[1] - pb[1];
}
