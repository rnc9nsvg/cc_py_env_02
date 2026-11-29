// クリア判定。どの条件を満たしていて、どれが足りないかを返す。
import { PARTS, PLACEABLE_PARTS, RETRY_INFO, RETRY_MODES } from './parts';
import { countParts, nodeName } from './board';
import { simulate } from './simulate';
import type { Board, SimResult, Stage } from './types';

export interface GoalCheck {
  key: 'successRate' | 'maxMonthlyCost' | 'successRateAfterFailure' | 'parts';
  label: string;
  ok: boolean;
  detail: string;
}

export interface Judgement {
  cleared: boolean;
  checks: GoalCheck[];
  sim: SimResult;
}

const pct = (v: number) => `${Math.floor(v * 1000) / 10}%`;
export const yen = (v: number) => `${v.toLocaleString('ja-JP')}円`;

/** 届け先の名前。"data" はデータ、外部サービスは盤面での名前 */
export function destinationLabel(key: string, board: Board): string {
  if (key === 'data') return 'データ';
  if (key === 'external') return '外部サービス';
  if (key === 'any') return 'どこでも';
  const n = board.nodes.find((x) => x.id === key);
  return n ? nodeName(n) : key;
}

export function partLimitProblems(board: Board, stage: Stage): string[] {
  const counts = countParts(board);
  const problems: string[] = [];
  for (const type of PLACEABLE_PARTS) {
    const used = counts[type] ?? 0;
    const limit = stage.availableParts[type] ?? 0;
    if (used > limit) problems.push(`${PARTS[type].name}は${limit}個まで（今${used}個）`);
  }
  // まだ習っていないやり直し方は使えない
  const allowed = stage.retryModes ?? [];
  for (const mode of RETRY_MODES) {
    if (!allowed.includes(mode) && board.edges.some((e) => e.retry === mode)) {
      problems.push(`「${RETRY_INFO[mode].name}」はこのステージでは使えない`);
    }
  }
  return problems;
}

export function judge(board: Board, stage: Stage): Judgement {
  const sim = simulate(board, stage);
  const { goals } = stage;
  const checks: GoalCheck[] = [];

  checks.push({
    key: 'successRate',
    label: `成功率 ${pct(goals.successRate)} 以上`,
    // 小数の誤差で 0.95 ちょうどが落ちないように少しだけ余裕を持たせる
    ok: sim.successRate + 1e-9 >= goals.successRate,
    detail:
      sim.deliveries.length > 1
        ? `今回は ${pct(sim.successRate)}（${sim.deliveries.map((d) => `${destinationLabel(d.key, board)} ${pct(d.rate)}`).join('・')}。いちばん低いものが成功率）`
        : `今回は ${pct(sim.successRate)}`,
  });

  if (goals.successRateAfterFailure !== undefined) {
    const v = sim.successRateAfterFailure ?? 0;
    checks.push({
      key: 'successRateAfterFailure',
      label: `障害が起きたあとも成功率 ${pct(goals.successRateAfterFailure)} 以上`,
      ok: v + 1e-9 >= goals.successRateAfterFailure,
      detail: `障害のあとは ${pct(v)}`,
    });
  }

  if (goals.maxMonthlyCost !== undefined) {
    checks.push({
      key: 'maxMonthlyCost',
      label: `月額 ${yen(goals.maxMonthlyCost)} 以内`,
      ok: sim.monthlyCost <= goals.maxMonthlyCost,
      detail: `今の構成は ${yen(sim.monthlyCost)}`,
    });
  }

  const problems = partLimitProblems(board, stage);
  checks.push({
    key: 'parts',
    label: (stage.retryModes ?? []).length > 0 ? '使える部品の数とリトライを守る' : '使える部品の数を守る',
    ok: problems.length === 0,
    detail: problems.length === 0 ? 'OK' : problems.join('、'),
  });

  return { cleared: checks.every((c) => c.ok), checks, sim };
}
