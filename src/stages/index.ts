// src/stages/ にある *.json を全部読み込む。ファイルを足すだけでステージが増える。
import { compareStageId, parseStage } from './schema';
import type { Stage } from '../sim/types';

const files = import.meta.glob('./*.json', { eager: true, import: 'default' });

export const STAGES: Stage[] = Object.entries(files)
  .map(([file, raw]) => parseStage(raw, file))
  .sort((a, b) => compareStageId(a.id, b.id));
