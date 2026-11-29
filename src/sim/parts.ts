import type { PartType, PlaceablePartType, RetryMode } from './types';

export interface PartSpec {
  type: PartType;
  name: string;
  /** 盤面のマスに出す短い表示（1〜2行） */
  label: string[];
  icon: string;
  role: string;
  /** パレットに出す性能のひとこと */
  short: string;
  /** 部品の一覧に出す、シミュでの動き方（計算は simulate.ts と合わせる） */
  behavior: string;
  /** 1コマ（1秒）に処理できる量。キューは ためられる上限 */
  capacity: number;
  monthlyCost: number;
  aws: string | null;
  gcp: string | null;
}

/** キャッシュで返せる割合 */
export const CACHE_HIT_RATE = 0.8;

// 数値は要件の初期値。プレイしてみて調整する前提。
export const PARTS: Record<PartType, PartSpec> = {
  user: {
    type: 'user',
    name: 'ユーザー',
    label: ['ユーザー'],
    icon: '👤',
    role: 'リクエストを出す',
    short: '—',
    behavior: 'ステージで決まった量のリクエストを、毎秒出す。',
    capacity: Infinity,
    monthlyCost: 0,
    aws: null,
    gcp: null,
  },
  webserver: {
    type: 'webserver',
    name: 'Webサーバー',
    label: ['Web', 'サーバー'],
    icon: '🖥️',
    role: 'リクエストを処理する',
    short: '100件/秒',
    behavior: '1秒に100件まで処理する。つなぎ先は「データ側」（データベース・キャッシュ）と「送る側」（外部サービス・キュー・一斉配信）の2つに分かれていて、両方につないだら、両方に全部届ける（注文を保存して、配送会社にも伝える、みたいに）。同じ側に何本もつないだら、手分けして均等に流す。キャッシュとデータベースの両方につないだら、まずキャッシュに聞いて（8割はここにある）、なかった2割だけデータベースに取りにいく。先に何もつながっていなければ、ここで返事をして成功（届け先が決まっているステージでは失敗）。',
    capacity: 100,
    monthlyCost: 10000,
    aws: 'EC2',
    gcp: 'Compute Engine',
  },
  database: {
    type: 'database',
    name: 'データベース',
    label: ['データ', 'ベース'],
    icon: '🗄️',
    role: 'データを保存する',
    short: '150件/秒',
    behavior: '1秒に150件まで受け止める。ここまで届けば成功。「書く」は必ずここ（本体）に届ける。先につなげるのは、リードレプリカへのコピーの線だけ。',
    capacity: 150,
    monthlyCost: 30000,
    aws: 'RDS',
    gcp: 'Cloud SQL',
  },
  replica: {
    type: 'replica',
    name: 'リードレプリカ',
    label: ['リード', 'レプリカ'],
    icon: '📖',
    role: 'データベースのコピー。読むだけを引き受ける',
    short: '読む150件/秒',
    behavior: 'データベース（本体）のコピー。1秒に150件まで「読む」を引き受ける。「書く」は受け付けないので、Webサーバーは本体にもつなぐ。データベースからこの部品へコピーの線をつないで、はじめて中身が入る（つないでいないと、読んでも見つからずに失敗）。Webサーバーがリードレプリカにつながっていたら、読むのは全部こっちに送る（キャッシュがあれば、キャッシュになかった分だけ）。',
    capacity: 150,
    monthlyCost: 30000,
    aws: 'RDS リードレプリカ',
    gcp: 'Cloud SQL リードレプリカ',
  },
  loadbalancer: {
    type: 'loadbalancer',
    name: 'ロードバランサー',
    label: ['ロード', 'バランサー'],
    icon: '⚖️',
    role: '複数サーバーに振り分ける',
    short: '1000件/秒',
    behavior: '1秒に1000件まで受けて、つないだ先に均等に配る。止まったサーバーには配らない。',
    capacity: 1000,
    monthlyCost: 10000,
    aws: 'ALB',
    gcp: 'Cloud Load Balancing',
  },
  cache: {
    type: 'cache',
    name: 'キャッシュ',
    label: ['キャッシュ'],
    icon: '⚡',
    role: 'よく使うデータを手前で返す',
    short: '8割を返す',
    behavior: 'よく使うデータを置いておく場所。Webサーバーからつなぐ。Webサーバーは、ほしいデータの8割をここから受け取れる。なかった2割は、Webサーバーが自分でデータベースに取りにいく。だから、Webサーバーはキャッシュとデータベースの両方につなぐ。キャッシュの先には何もつなげない（終点）。',
    capacity: 1000,
    monthlyCost: 10000,
    aws: 'ElastiCache',
    gcp: 'Memorystore',
  },
  queue: {
    type: 'queue',
    name: 'キュー',
    label: ['キュー'],
    icon: '📥',
    role: '急増したリクエストをためて、あとで順番に流す',
    short: '1000件ためる',
    behavior: 'さばききれない分を1000件までためておいて、後ろの部品がさばける量ずつ流す。ためきれない分と、最後まで残った分は失敗。',
    capacity: 1000,
    monthlyCost: 5000,
    aws: 'SQS',
    gcp: 'Cloud Tasks',
  },
  pubsub: {
    type: 'pubsub',
    name: '一斉配信（Pub/Sub）',
    label: ['一斉配信'],
    icon: '📢',
    role: '同じものを、つないだ先の全部に1つずつ届ける',
    short: '全部に届ける',
    behavior: '1秒に1000件まで受けて、つないだ先の全部に、同じものを1つずつ送る（キューは1件を1か所にしか送らないけど、こっちは全部に送る）。送る側は、相手が何社いても、ここに1回出すだけでいい。ためておく場所はないので、止まっている相手に送った分はそこで失敗。相手の手前にキューをはさめば、止まっている間の分もなくさずに済む。',
    capacity: 1000,
    monthlyCost: 5000,
    aws: 'SNS',
    gcp: 'Pub/Sub',
  },
  external: {
    type: 'external',
    name: '外部サービス',
    label: ['外部', 'サービス'],
    icon: '🏢',
    role: 'よその会社のシステム。依頼を受け取る',
    short: '100件/秒',
    behavior: '配送会社や決済会社のような、よその会社のシステム。最初から置いてあって、自分では置いたり消したりできない。1秒に100件まで受け付けて、届いたら成功。止まったり遅くなったりすることがあるけど、こっちでは直せない。外部サービスの先には何もつなげない（終点）。',
    capacity: 100,
    monthlyCost: 0,
    aws: null,
    gcp: null,
  },
};

/** やり直す回数の上限 */
export const MAX_RETRIES = 3;

/** 1回目・2回目・3回目のやり直しまでに、何コマあけるか */
export const RETRY_DELAYS: Record<RetryMode, number[]> = {
  immediate: [1, 1, 1],
  backoff: [1, 2, 4],
};

export const RETRY_MODES: RetryMode[] = ['immediate', 'backoff'];

export const RETRY_INFO: Record<RetryMode, { name: string; mark: string; behavior: string }> = {
  immediate: {
    name: 'すぐやり直す',
    mark: '↻すぐ',
    behavior: '断られたら、次の1秒でもう一度送る。3回までやり直して、だめなら失敗。',
  },
  backoff: {
    name: '間をあけてやり直す',
    mark: '↻間隔',
    behavior: '断られたら、1秒・2秒・4秒と、だんだん間をあけてもう一度送る。3回までやり直して、だめなら失敗。',
  },
};

/** リトライを設定できる線（つなぎ元。つなぎ先は外部サービスだけ） */
export const RETRY_FROM: PartType[] = ['webserver', 'pubsub'];

/** 最初から置いてあって、置いたり消したりできない部品 */
export const FIXED_PARTS: PartType[] = ['user', 'external'];

export const PLACEABLE_PARTS: PlaceablePartType[] = [
  'webserver',
  'database',
  'replica',
  'loadbalancer',
  'cache',
  'queue',
  'pubsub',
];

/** Webサーバーのつなぎ先のうち「データ側」（保存・読み出し） */
export const DATA_SIDE: PartType[] = ['cache', 'database', 'replica'];
/** Webサーバーのつなぎ先のうち「送る側」（よそに伝える） */
export const SEND_SIDE: PartType[] = ['external', 'queue', 'pubsub'];

/** つないでいい組み合わせ（つなぎ元 → つなぎ先） */
export const ALLOWED_TARGETS: Record<PartType, PartType[]> = {
  user: ['webserver', 'loadbalancer', 'queue'],
  queue: ['webserver', 'loadbalancer', 'external'],
  loadbalancer: ['webserver'],
  webserver: ['database', 'replica', 'cache', 'external', 'queue', 'pubsub'],
  pubsub: ['webserver', 'queue', 'external'],
  cache: [],
  database: ['replica'],
  replica: [],
  external: [],
};
