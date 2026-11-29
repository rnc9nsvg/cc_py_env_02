import { describe, expect, it } from 'vitest';
import { simulate, rpsAt } from '../src/sim/simulate';
import { judge } from '../src/sim/judge';
import { addEdge, addNode, canConnect, edgeKey, removeNode, withUser } from '../src/sim/board';
import { parseStage } from '../src/stages/schema';
import type { Board, Stage } from '../src/sim/types';

function stage(over: Partial<Stage> = {}): Stage {
  return {
    id: 't',
    chapter: 1,
    title: 't',
    story: 't',
    traffic: { rps: 100, pattern: 'constant', ticks: 10 },
    events: [],
    availableParts: { webserver: 9, database: 9, loadbalancer: 9, cache: 9, queue: 9 },
    prePlaced: withUser({ nodes: [], edges: [] }),
    goals: { successRate: 0.95 },
    unlockCard: null,
    quiz: { question: 'q', choices: ['a', 'b', 'c'], answer: 0, explanation: 'e' },
    ...over,
  };
}

const n = (id: string, type: Board['nodes'][number]['type'], x = 0, y = 1) => ({ id, type, x, y });
const e = (from: string, to: string) => ({ from, to });
const user = n('user', 'user', 0, 0);

describe('基本の流れ', () => {
  it('何もつながっていなければ全部失敗', () => {
    const r = simulate({ nodes: [user], edges: [] }, stage());
    expect(r.total).toBe(1000);
    expect(r.succeeded).toBe(0);
    expect(r.ticks[0].nodes.user.deadEnd).toBe(100);
  });

  it('Webサーバーは100 rpsまで。あふれた分は失敗', () => {
    const b = { nodes: [user, n('w', 'webserver')], edges: [e('user', 'w')] };
    const r = simulate(b, stage({ traffic: { rps: 150, pattern: 'constant', ticks: 10 } }));
    expect(r.successRate).toBeCloseTo(100 / 150);
    expect(r.ticks[0].nodes.w.dropped).toBeCloseTo(50);
    expect(r.ticks[0].nodes.w.load).toBeCloseTo(1.5);
  });

  it('データが必要なステージでは、Webサーバーで止まると失敗', () => {
    const b = { nodes: [user, n('w', 'webserver')], edges: [e('user', 'w')] };
    const r = simulate(b, stage({ goals: { successRate: 0.9, needsData: true } }));
    expect(r.succeeded).toBe(0);
    expect(r.ticks[0].nodes.w.deadEnd).toBe(100);
  });

  it('データベースは150 rpsまで', () => {
    const b = {
      nodes: [user, n('lb', 'loadbalancer'), n('w1', 'webserver', 0, 2), n('w2', 'webserver', 1, 2), n('db', 'database', 0, 3)],
      edges: [e('user', 'lb'), e('lb', 'w1'), e('lb', 'w2'), e('w1', 'db'), e('w2', 'db')],
    };
    const r = simulate(b, stage({ traffic: { rps: 200, pattern: 'constant', ticks: 1 }, goals: { successRate: 0.9, needsData: true } }));
    expect(r.succeeded).toBeCloseTo(150);
    expect(r.ticks[0].nodes.db.dropped).toBeCloseTo(50);
  });
});

describe('ロードバランサー', () => {
  const b: Board = {
    nodes: [user, n('lb', 'loadbalancer'), n('w1', 'webserver', 0, 2), n('w2', 'webserver', 1, 2), n('w3', 'webserver', 2, 2)],
    edges: [e('user', 'lb'), e('lb', 'w1'), e('lb', 'w2'), e('lb', 'w3')],
  };

  it('つながった先に均等に振り分ける', () => {
    const r = simulate(b, stage({ traffic: { rps: 240, pattern: 'constant', ticks: 1 } }));
    for (const id of ['w1', 'w2', 'w3']) expect(r.ticks[0].nodes[id].incoming).toBeCloseTo(80);
    expect(r.ticks[0].edges['lb->w2']).toBeCloseTo(80);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('止まったサーバーには振り分けない', () => {
    const s = stage({
      traffic: { rps: 200, pattern: 'constant', ticks: 10 },
      events: [{ tick: 5, type: 'fail', target: 'webserver', count: 1 }],
    });
    const r = simulate(b, s);
    expect(r.ticks[4].nodes.w1.down).toBe(false);
    expect(r.ticks[5].nodes.w1.down).toBe(true); // 上の段・左の列から止まる
    expect(r.ticks[5].nodes.w1.incoming).toBe(0);
    expect(r.ticks[5].nodes.w2.incoming).toBeCloseTo(100);
    expect(r.successRateAfterFailure).toBeCloseTo(1);
  });

  it('LBなしで直接つなぐと、止まったサーバーにも送ってしまう', () => {
    const direct: Board = {
      nodes: [user, n('w1', 'webserver', 0, 2), n('w2', 'webserver', 1, 2)],
      edges: [e('user', 'w1'), e('user', 'w2')],
    };
    const r = simulate(direct, stage({ traffic: { rps: 100, pattern: 'constant', ticks: 10 }, events: [{ tick: 0, type: 'fail', target: 'webserver', count: 1 }] }));
    expect(r.successRate).toBeCloseTo(0.5);
    expect(r.successRateAfterFailure).toBeCloseTo(0.5);
  });
});

describe('キャッシュ（キャッシュアサイド）', () => {
  const need = stage({ goals: { successRate: 0.9, needsData: true } });

  it('Webがキャッシュとデータベースの両方につながっていたら、8割をキャッシュ、2割をデータベースに取りにいく', () => {
    const b = {
      nodes: [user, n('w', 'webserver'), n('c', 'cache', 0, 2), n('db', 'database', 1, 2)],
      edges: [e('user', 'w'), e('w', 'c'), e('w', 'db')],
    };
    const r = simulate(b, need);
    expect(r.ticks[0].nodes.c.incoming).toBeCloseTo(80);
    expect(r.ticks[0].nodes.db.incoming).toBeCloseTo(20);
    expect(r.ticks[0].edges[edgeKey('w', 'c')]).toBeCloseTo(80);
    expect(r.ticks[0].edges[edgeKey('w', 'db')]).toBeCloseTo(20);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('データベースにつながっていないと、キャッシュになかった2割は見つからずに失敗', () => {
    const b = { nodes: [user, n('w', 'webserver'), n('c', 'cache', 0, 2)], edges: [e('user', 'w'), e('w', 'c')] };
    const r = simulate(b, need);
    expect(r.ticks[0].nodes.w.deadEnd).toBeCloseTo(20);
    expect(r.successRate).toBeCloseTo(0.8);
  });

  it('キャッシュがなければ、全部データベースに取りにいく', () => {
    const b = { nodes: [user, n('w', 'webserver'), n('db', 'database', 0, 2)], edges: [e('user', 'w'), e('w', 'db')] };
    const r = simulate(b, need);
    expect(r.ticks[0].nodes.db.incoming).toBeCloseTo(100);
  });

  it('データベースが2台なら、なかった2割を均等に分ける', () => {
    const b = {
      nodes: [user, n('w', 'webserver'), n('c', 'cache', 0, 2), n('db1', 'database', 1, 2), n('db2', 'database', 2, 2)],
      edges: [e('user', 'w'), e('w', 'c'), e('w', 'db1'), e('w', 'db2')],
    };
    const r = simulate(b, need);
    expect(r.ticks[0].nodes.db1.incoming).toBeCloseTo(10);
    expect(r.ticks[0].nodes.db2.incoming).toBeCloseTo(10);
  });

  it('キャッシュは終点なので、データベースにはつなげない', () => {
    const b = { nodes: [user, n('c', 'cache', 0, 2), n('db', 'database', 1, 2)], edges: [] };
    const check = canConnect(b, 'c', 'db');
    expect(check.ok).toBe(false);
  });
});

describe('キュー', () => {
  const b: Board = { nodes: [user, n('q', 'queue'), n('w', 'webserver', 0, 2)], edges: [e('user', 'q'), e('q', 'w')] };

  it('急増した分をためて、後ろがさばける速さで流す', () => {
    const s = stage({ traffic: { rps: 50, pattern: 'spike', ticks: 10, spike: { start: 2, duration: 1, rps: 250 } } });
    expect(rpsAt(s, 2)).toBe(250);
    const r = simulate(b, s);
    expect(r.ticks[2].nodes.q.processed).toBe(100);
    expect(r.ticks[2].nodes.q.buffer).toBe(150);
    expect(r.ticks[2].nodes.w.dropped).toBe(0);
    expect(r.leftInQueue).toBe(0);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('ためられる上限を超えた分は失敗', () => {
    const r = simulate(b, stage({ traffic: { rps: 300, pattern: 'constant', ticks: 10 } }));
    // 毎コマ200ずつたまり、5コマ目（tick 4）で上限1000に届き、その次からあふれる
    expect(r.ticks[4].nodes.q.dropped).toBe(0);
    expect(r.ticks[5].nodes.q.dropped).toBe(200);
    expect(r.ticks[9].nodes.q.buffer).toBe(1000);
  });

  it('最後までキューに残った分は失敗に数える', () => {
    const r = simulate(b, stage({ traffic: { rps: 150, pattern: 'constant', ticks: 4 } }));
    expect(r.leftInQueue).toBe(200);
    expect(r.succeeded).toBe(400);
  });
});

describe('クリア判定', () => {
  const b: Board = { nodes: [user, n('w', 'webserver')], edges: [e('user', 'w')] };

  it('コストの上限を超えたらクリアにならない', () => {
    const j = judge(b, stage({ goals: { successRate: 0.9, maxMonthlyCost: 5000 } }));
    expect(j.cleared).toBe(false);
    expect(j.checks.find((c) => c.key === 'maxMonthlyCost')?.ok).toBe(false);
  });

  it('使える部品の数を超えたらクリアにならない', () => {
    const j = judge(b, stage({ availableParts: {} }));
    expect(j.cleared).toBe(false);
    expect(j.checks.find((c) => c.key === 'parts')?.detail).toContain('Webサーバー');
  });

  it('条件を全部満たせばクリア', () => {
    expect(judge(b, stage()).cleared).toBe(true);
  });
});

describe('盤面の操作', () => {
  it('つないでいい組み合わせだけつなげる', () => {
    let b = withUser({ nodes: [], edges: [] });
    b = addNode(b, 'database', 0, 2);
    expect(canConnect(b, 'user', 'database1').ok).toBe(false);
    b = addNode(b, 'webserver', 1, 2);
    b = addEdge(b, 'user', 'webserver1');
    b = addEdge(b, 'webserver1', 'database1');
    expect(b.edges).toHaveLength(2);
    expect(canConnect(b, 'user', 'webserver1').ok).toBe(false); // 2回目
  });

  it('埋まっているマスには置けない', () => {
    const b = addNode(withUser({ nodes: [], edges: [] }), 'webserver', 1, 0);
    expect(b.nodes).toHaveLength(1);
  });

  it('部品を消すとつながっている線も消える。ユーザーは消せない', () => {
    let b = withUser({ nodes: [], edges: [] });
    b = addNode(b, 'webserver', 1, 2);
    b = addEdge(b, 'user', 'webserver1');
    b = removeNode(b, 'webserver1');
    expect(b.edges).toHaveLength(0);
    expect(removeNode(b, 'user').nodes).toHaveLength(1);
  });
});

describe('外部サービス（システム間連携）', () => {
  const ext = n('x', 'external', 0, 3);
  const direct: Board = { nodes: [user, n('w', 'webserver'), ext], edges: [e('user', 'w'), e('w', 'x')] };
  const viaQueue: Board = {
    nodes: [user, n('w', 'webserver'), n('q', 'queue', 0, 2), ext],
    edges: [e('user', 'w'), e('w', 'q'), e('q', 'x')],
  };
  const needExt = (over: Partial<Stage> = {}) =>
    stage({ traffic: { rps: 60, pattern: 'constant', ticks: 30 }, goals: { successRate: 0.95, needsExternal: true }, ...over });

  it('外部サービスに届いたら成功', () => {
    expect(simulate(direct, needExt()).successRate).toBeCloseTo(1);
  });

  it('外部サービスまで届けるステージでは、Webサーバーで止めると失敗', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), ext], edges: [e('user', 'w')] };
    expect(simulate(b, needExt()).successRate).toBe(0);
  });

  it('データまで届けるステージでは、外部サービスに届いても成功にならない', () => {
    expect(simulate(direct, stage({ goals: { successRate: 0.9, needsData: true } })).successRate).toBe(0);
  });

  it('止まる障害に duration があれば、そのコマ数で元に戻る', () => {
    const s = needExt({ events: [{ tick: 10, type: 'fail', target: 'external', count: 1, duration: 5 }] });
    const r = simulate(direct, s);
    expect(r.ticks[9].nodes.x.down).toBe(false);
    expect(r.ticks[10].nodes.x.down).toBe(true);
    expect(r.ticks[14].nodes.x.down).toBe(true);
    expect(r.ticks[15].nodes.x.down).toBe(false);
    // 30コマのうち5コマぶん失敗する
    expect(r.successRate).toBeCloseTo(25 / 30);
  });

  it('duration がなければ、最後まで止まったまま（今までのステージと同じ）', () => {
    const s = needExt({ events: [{ tick: 10, type: 'fail', target: 'external', count: 1 }] });
    expect(simulate(direct, s).ticks[29].nodes.x.down).toBe(true);
  });

  it('遅くなる障害の間は、処理できる量が減ってあふれる', () => {
    const s = needExt({ events: [{ tick: 5, type: 'slow', target: 'external', count: 1, duration: 3, capacity: 40 }] });
    const r = simulate(direct, s);
    expect(r.ticks[5].nodes.x.processed).toBe(40);
    expect(r.ticks[5].nodes.x.dropped).toBe(20);
    expect(r.ticks[8].nodes.x.processed).toBe(60);
  });

  it('キューをはさむと、止まっている間はためて、戻ったら追いついて全部届く（非同期）', () => {
    const s = needExt({ events: [{ tick: 10, type: 'fail', target: 'external', count: 1, duration: 5 }] });
    const r = simulate(viaQueue, s);
    expect(r.ticks[14].nodes.q.buffer).toBeCloseTo(300);
    expect(r.leftInQueue).toBeCloseTo(0);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('キューにたまった分が最後までに送りきれなければ、その分は失敗', () => {
    const s = needExt({ traffic: { rps: 60, pattern: 'constant', ticks: 16 }, events: [{ tick: 10, type: 'fail', target: 'external', count: 1, duration: 5 }] });
    const r = simulate(viaQueue, s);
    expect(r.leftInQueue).toBeGreaterThan(0);
    expect(r.successRate).toBeLessThan(1);
  });

  it('Webサーバーとキューから外部サービスにつなげる。外部サービスの先にはつなげない', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), n('q', 'queue', 0, 2), ext, n('db', 'database', 1, 3)], edges: [] };
    expect(canConnect(b, 'w', 'x').ok).toBe(true);
    expect(canConnect(b, 'w', 'q').ok).toBe(true);
    expect(canConnect(b, 'q', 'x').ok).toBe(true);
    expect(canConnect(b, 'x', 'db').ok).toBe(false);
  });

  it('外部サービスは消せない', () => {
    expect(removeNode(direct, 'x')).toBe(direct);
  });
});

describe('ステージの読み込み（第4章の項目）', () => {
  const base = {
    id: 'x', chapter: 4, title: 't', story: 't',
    traffic: { rps: 10, pattern: 'constant', ticks: 10 },
    availableParts: { webserver: 1 },
    prePlaced: { nodes: [{ id: 'user', type: 'user', x: 1, y: 0 }, { id: 'ext', type: 'external', x: 1, y: 5 }], edges: [] },
    goals: { successRate: 0.9, needsExternal: true },
    unlockCard: null,
    quiz: { question: 'q', choices: ['a', 'b', 'c'], answer: 0, explanation: 'e' },
  };

  it('slow には capacity が要る', () => {
    expect(() => parseStage({ ...base, events: [{ tick: 1, type: 'slow', target: 'external', count: 1 }] }, 'x')).toThrow('capacity');
  });

  it('needsExternal なのに外部サービスが置いてなければエラー', () => {
    expect(() => parseStage({ ...base, events: [], prePlaced: [] }, 'x')).toThrow('外部サービス');
  });
});
