// シミュレーションで使う型。UI には依存しない。

export type PartType = 'user' | 'webserver' | 'database' | 'replica' | 'loadbalancer' | 'cache' | 'queue' | 'pubsub' | 'external';

/** 最初から盤面に置いてあり、プレイヤーは置いたり消したりできない部品 */
export type FixedPartType = 'user' | 'external';

/** プレイヤーが置ける部品 */
export type PlaceablePartType = Exclude<PartType, FixedPartType>;

/** 断られたときのやり直し方。immediate：すぐやり直す ／ backoff：間をあけてやり直す */
export type RetryMode = 'immediate' | 'backoff';

export interface BoardNode {
  id: string;
  type: PartType;
  x: number; // 列（0 始まり）
  y: number; // 行（0 始まり）
  /** 盤面に出す名前（外部サービスの「配送会社」など）。書かなければ部品の名前 */
  name?: string;
  /** 外部サービスの受け付け上限（レート制限）。1秒に何件まで。書かなければ部品の処理できる量 */
  limit?: number;
}

export interface BoardEdge {
  from: string;
  to: string;
  /** 断られたときのやり直し方（Webサーバー・一斉配信 → 外部サービスの線だけ）。書かなければやり直さない */
  retry?: RetryMode;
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
  /** リクエストのうち「書く」の割合（0〜1）。残りは「読む」。書かなければ 0（全部「読む」として今までどおり計算） */
  writeRatio?: number;
}

export interface StageEvent {
  tick: number;
  /** fail：止まる ／ slow：遅くなる（処理できる量が減る） */
  type: 'fail' | 'slow';
  target: Exclude<PartType, 'user'>;
  /** 部品を1つ名指しするとき（「決済会社だけ止まる」など）。書かなければ target の種類から上の段・左の列の順に選ぶ */
  targetId?: string;
  count: number;
  /** 何コマで元に戻るか。書かなければ最後まで戻らない */
  duration?: number;
  /** slow のとき：その間に1秒で処理できる量 */
  capacity?: number;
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
  /** true なら、外部サービスまで届いて初めて成功 */
  needsExternal?: boolean;
  /**
   * 届け先を複数にするとき。"data"（データベースかキャッシュ）か、外部サービスの id を並べる。
   * 届け先ごとに届いた割合を出して、いちばん低い値を成功率にする。needsData / needsExternal とは一緒に書かない
   */
  destinations?: string[];
}

/** 解説カード。part があれば部品のカード、なければ考え方のカード（リトライなど） */
export interface UnlockCard {
  part?: Exclude<PartType, 'user'>;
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
  chapter: 1 | 2 | 3 | 4;
  title: string;
  story: string;
  traffic: Traffic;
  events: StageEvent[];
  availableParts: Partial<Record<PlaceablePartType, number>>;
  prePlaced: Board;
  goals: Goals;
  unlockCard: UnlockCard | null;
  /** このステージで線に設定できるやり直し方。書かなければリトライは使えない */
  retryModes?: RetryMode[];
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

/** 届け先ごとの結果。key は "data"・"external"（どの外部サービスでもいい）・外部サービスの id・"any"（どこでもいい） */
export interface Delivery {
  key: string;
  delivered: number;
  /** 全リクエストのうち、ここに届いた割合（0〜1） */
  rate: number;
}

export interface SimResult {
  ticks: TickResult[];
  total: number;
  succeeded: number;
  failed: number;
  successRate: number;
  /** 最初の障害イベント以降の成功率。イベントがなければ null */
  successRateAfterFailure: number | null;
  /** 届け先ごとの結果。成功率は、この中でいちばん低い rate */
  deliveries: Delivery[];
  /** 最後までキューに残って処理されなかった量 */
  leftInQueue: number;
  /** 最後までやり直し待ちのままだった量 */
  leftInRetry: number;
  monthlyCost: number;
}
