import type { PartType, PlaceablePartType } from './types';

export interface PartSpec {
  type: PartType;
  name: string;
  /** 盤面のマスに出す短い表示（1〜2行） */
  label: string[];
  icon: string;
  role: string;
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
    capacity: 1000,
    monthlyCost: 5000,
    aws: 'SQS',
    gcp: 'Pub/Sub',
  },
};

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
  queue: ['webserver', 'loadbalancer'],
  loadbalancer: ['webserver'],
  webserver: ['database', 'cache'],
  cache: ['database'],
  database: [],
};
