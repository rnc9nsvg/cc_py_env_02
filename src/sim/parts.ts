import type { PartType, PlaceablePartType } from './types';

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
    behavior: '1秒に100件まで処理する。つないだ先が複数あれば均等に流す。キャッシュとデータベースの両方につないだら、まずキャッシュに聞いて（8割はここにある）、なかった2割だけデータベースに取りにいく。先に何もつながっていなければ、ここで返事をして成功（「データまで届けて成功」の条件があるステージでは失敗）。',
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
    behavior: '1秒に150件まで受け止める。ここまで届けば成功。データベースの先には何もつなげない（終点）。',
    capacity: 150,
    monthlyCost: 30000,
    aws: 'RDS',
    gcp: 'Cloud SQL',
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

/** 最初から置いてあって、置いたり消したりできない部品 */
export const FIXED_PARTS: PartType[] = ['user', 'external'];

export const PLACEABLE_PARTS: PlaceablePartType[] = [
  'webserver',
  'database',
  'loadbalancer',
  'cache',
  'queue',
];

/** つないでいい組み合わせ（つなぎ元 → つなぎ先） */
export const ALLOWED_TARGETS: Record<PartType, PartType[]> = {
  user: ['webserver', 'loadbalancer', 'queue'],
  queue: ['webserver', 'loadbalancer', 'external'],
  loadbalancer: ['webserver'],
  webserver: ['database', 'cache', 'external', 'queue'],
  cache: [],
  database: [],
  external: [],
};
