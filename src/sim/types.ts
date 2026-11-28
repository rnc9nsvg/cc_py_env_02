// シミュレーションで使う型。UI には依存しない。

export type PartType = 'user' | 'webserver' | 'database' | 'loadbalancer' | 'cache' | 'queue';

/** プレイヤーが置ける部品（ユーザーは最初から置いてあり、置けない） */
export type PlaceablePartType = Exclude<PartType, 'user'>;

export interface BoardNode {
  id: string;
  type: PartType;
  x: number; // 列（0 始まり）
  y: number; // 行（0 始まり）
}

export interface BoardEdge {
  from: string;
  to: string;
}

export interface Board {
  nodes: BoardNode[];
  edges: BoardEdge[];
}

export interface Traffic {
  rps: number;
  pattern: 'constant' | 'spike';
  ticks: number;
  /** pattern が spike のとき：start コマ目から duration コマの間だけ rps が spike.rps になる */
  spike?: { start: number; duration: number; rps: number };
}

export interface FailEvent {
  tick: number;
  type: 'fail';
  target: PlaceablePartType;
  count: number;
}

export interface Goals {
  /** 全リクエストのうち成功した割合の下限（0〜1） */
  successRate: number;
  /** 月額合計の上限（円） */
  maxMonthlyCost?: number;
  /** 障害イベントが起きたコマ以降の成功率の下限（0〜1） */
  successRateAfterFailure?: number;
  /** true なら、データ（データベースかキャッシュ）まで届いて初めて成功 */
  needsData?: boolean;
}

export interface UnlockCard {
  part: PlaceablePartType;
  title: string;
  body: string;
}

export interface Quiz {
  question: string;
  choices: string[];
  answer: number;
  explanation: string;
}

export interface Stage {
  id: string;
  chapter: 1 | 2 | 3;
  title: string;
  story: string;
  traffic: Traffic;
  events: FailEvent[];
  availableParts: Partial<Record<PlaceablePartType, number>>;
  prePlaced: Board;
  goals: Goals;
  unlockCard: UnlockCard | null;
  hint?: string;
  quiz: Quiz;
}

export interface NodeTickStat {
  /** このコマに届いた量 */
  incoming: number;
  /** 処理できた量 */
  processed: number;
  /** 処理しきれずにあふれた量 */
  dropped: number;
  /** 行き止まり（つなぎ先がない・データまで届かない）で失敗した量 */
  deadEnd: number;
  /** 負荷（incoming / 処理能力）。キューは buffer / 上限 */
  load: number;
  down: boolean;
  /** キューにたまっている量 */
  buffer?: number;
}

export interface TickResult {
  tick: number;
  generated: number;
  succeeded: number;
  nodes: Record<string, NodeTickStat>;
  /** キーは "from->to" */
  edges: Record<string, number>;
}

export interface SimResult {
  ticks: TickResult[];
  total: number;
  succeeded: number;
  failed: number;
  successRate: number;
  /** 最初の障害イベント以降の成功率。イベントがなければ null */
  successRateAfterFailure: number | null;
  /** 最後までキューに残って処理されなかった量 */
  leftInQueue: number;
  monthlyCost: number;
}
