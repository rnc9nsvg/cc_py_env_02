import { describe, expect, it } from 'vitest';
import { simulate, rpsAt } from '../src/sim/simulate';
import { judge } from '../src/sim/judge';
import { addEdge, addNode, canConnect, canRetry, edgeKey, removeNode, setRetry, withUser } from '../src/sim/board';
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

describe('届け先が複数（保存と連絡を両方やる）', () => {
  const ship = { ...n('ship', 'external', 1, 5), name: '配送会社' };
  const pay = { ...n('pay', 'external', 2, 5), name: '決済会社' };
  const db = n('db', 'database', 0, 4);
  const both = (over: Partial<Stage> = {}) =>
    stage({ traffic: { rps: 60, pattern: 'constant', ticks: 10 }, goals: { successRate: 0.95, destinations: ['data', 'ship'] }, ...over });

  it('Webサーバーをデータ側と送る側の両方につなぐと、両方に全部届く', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), db, ship], edges: [e('user', 'w'), e('w', 'db'), e('w', 'ship')] };
    const r = simulate(b, both());
    expect(r.ticks[0].nodes.db.incoming).toBeCloseTo(60);
    expect(r.ticks[0].nodes.ship.incoming).toBeCloseTo(60);
    expect(r.deliveries.map((d) => [d.key, d.rate])).toEqual([['data', 1], ['ship', 1]]);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('届け先の1つにしか届かなければ、いちばん低い割合が成功率になる', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), db, ship], edges: [e('user', 'w'), e('w', 'db')] };
    const r = simulate(b, both());
    expect(r.deliveries.find((d) => d.key === 'data')?.rate).toBeCloseTo(1);
    expect(r.deliveries.find((d) => d.key === 'ship')?.rate).toBe(0);
    expect(r.successRate).toBe(0);
  });

  it('同じ側に何本もつなぐと、手分けして均等に分ける（今までどおり）', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), ship, pay], edges: [e('user', 'w'), e('w', 'ship'), e('w', 'pay')] };
    const r = simulate(b, both({ goals: { successRate: 0.95, destinations: ['ship', 'pay'] } }));
    expect(r.ticks[0].nodes.ship.incoming).toBeCloseTo(30);
    expect(r.successRate).toBeCloseTo(0.5);
  });

  it('届け先に入っていない外部サービスに届いた分は失敗', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), ship, pay], edges: [e('user', 'w'), e('w', 'pay')] };
    const r = simulate(b, both({ goals: { successRate: 0.95, destinations: ['ship'] } }));
    expect(r.ticks[0].nodes.pay.deadEnd).toBeCloseTo(60);
    expect(r.successRate).toBe(0);
  });

  it('結果の説明に、届け先ごとの割合を名前つきで出す', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), db, ship], edges: [e('user', 'w'), e('w', 'db')] };
    const detail = judge(b, both()).checks.find((c) => c.key === 'successRate')!.detail;
    expect(detail).toContain('データ 100%');
    expect(detail).toContain('配送会社 0%');
  });
});

describe('一斉配信（Pub/Sub）', () => {
  const exts = [
    { ...n('a', 'external', 0, 5), name: 'A社' },
    { ...n('b', 'external', 1, 5), name: 'B社' },
    { ...n('c', 'external', 2, 5), name: 'C社' },
  ];
  const fanout: Board = {
    nodes: [user, n('w', 'webserver'), n('p', 'pubsub', 1, 3), ...exts],
    edges: [e('user', 'w'), e('w', 'p'), e('p', 'a'), e('p', 'b'), e('p', 'c')],
  };
  const three = (over: Partial<Stage> = {}) =>
    stage({ traffic: { rps: 60, pattern: 'constant', ticks: 30 }, goals: { successRate: 0.95, destinations: ['a', 'b', 'c'] }, ...over });

  it('つないだ先の全部に、同じ量を1つずつ送る', () => {
    const r = simulate(fanout, three());
    for (const id of ['a', 'b', 'c']) {
      expect(r.ticks[0].nodes[id].incoming).toBeCloseTo(60);
      expect(r.ticks[0].edges[edgeKey('p', id)]).toBeCloseTo(60);
    }
    expect(r.successRate).toBeCloseTo(1);
  });

  it('ためる場所はないので、止まっている相手に送った分は失敗', () => {
    const r = simulate(fanout, three({ events: [{ tick: 10, type: 'fail', target: 'external', targetId: 'b', count: 1, duration: 5 }] }));
    expect(r.ticks[10].nodes.a.down).toBe(false);
    expect(r.ticks[10].nodes.b.down).toBe(true);
    expect(r.deliveries.find((d) => d.key === 'a')?.rate).toBeCloseTo(1);
    expect(r.deliveries.find((d) => d.key === 'b')?.rate).toBeCloseTo(25 / 30);
    expect(r.successRate).toBeCloseTo(25 / 30);
  });

  it('止まる相手の手前にキューをはさむと、戻ったあとに届く', () => {
    const b: Board = {
      nodes: [...fanout.nodes, n('q', 'queue', 1, 4)],
      edges: [e('user', 'w'), e('w', 'p'), e('p', 'a'), e('p', 'q'), e('q', 'b'), e('p', 'c')],
    };
    const r = simulate(b, three({ events: [{ tick: 10, type: 'fail', target: 'external', targetId: 'b', count: 1, duration: 5 }] }));
    expect(r.ticks[14].nodes.q.buffer).toBeCloseTo(300);
    expect(r.leftInQueue).toBeCloseTo(0);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('Webサーバーからつなげて、Webサーバー・キュー・外部サービスにつなげる', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), n('p', 'pubsub', 1, 3), n('q', 'queue', 2, 3), n('w2', 'webserver', 3, 3), exts[0], n('db', 'database', 3, 4)], edges: [] };
    expect(canConnect(b, 'w', 'p').ok).toBe(true);
    expect(canConnect(b, 'p', 'q').ok).toBe(true);
    expect(canConnect(b, 'p', 'w2').ok).toBe(true);
    expect(canConnect(b, 'p', 'a').ok).toBe(true);
    expect(canConnect(b, 'user', 'p').ok).toBe(false);
    expect(canConnect(b, 'p', 'db').ok).toBe(false);
  });
});

describe('同じものが同じ届け先に2回届くつなぎ方はできない', () => {
  it('一斉配信から、直接とキュー経由の両方で同じ相手につなぐ', () => {
    let b: Board = {
      nodes: [user, n('w', 'webserver'), n('p', 'pubsub', 1, 3), n('q', 'queue', 1, 4), { ...n('x', 'external', 1, 5), name: '決済会社' }],
      edges: [e('user', 'w'), e('w', 'p'), e('p', 'x'), e('q', 'x')],
    };
    const check = canConnect(b, 'p', 'q');
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain('決済会社に2回届いて');
    b = addEdge(b, 'p', 'q');
    expect(b.edges).toHaveLength(4);
  });

  it('Webサーバーのデータ側と、送る側の先の両方からデータベースに届く', () => {
    const b: Board = {
      nodes: [user, n('w', 'webserver'), n('q', 'queue', 1, 2), n('w2', 'webserver', 1, 3), n('db', 'database', 0, 4)],
      edges: [e('user', 'w'), e('w', 'db'), e('w', 'q'), e('q', 'w2')],
    };
    const check = canConnect(b, 'w2', 'db');
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain('データベース・キャッシュ');
  });

  it('ロードバランサーで手分けした先が同じデータベースにつながるのは、二重にならないのでOK', () => {
    const b: Board = {
      nodes: [user, n('lb', 'loadbalancer'), n('w1', 'webserver', 0, 2), n('w2', 'webserver', 1, 2), n('db', 'database', 0, 4)],
      edges: [e('user', 'lb'), e('lb', 'w1'), e('lb', 'w2'), e('w1', 'db')],
    };
    expect(canConnect(b, 'w2', 'db').ok).toBe(true);
  });
});

describe('キューは、相手がこのコマにまだ受け取れる分だけ送る', () => {
  it('ほかから相手に届いている分を引いてから送る', () => {
    const b: Board = {
      nodes: [user, n('w', 'webserver'), n('q', 'queue', 1, 3), n('x', 'external', 1, 5)],
      edges: [e('user', 'w'), e('w', 'q'), e('w', 'x'), e('q', 'x')],
    };
    // Webサーバーから直接 30、キューに 30。外部サービスは 100 まで → キューが流せるのは残りの 70 まで
    const s = stage({
      traffic: { rps: 60, pattern: 'constant', ticks: 30 },
      goals: { successRate: 0.95, needsExternal: true },
      events: [{ tick: 10, type: 'slow', target: 'external', count: 1, duration: 5, capacity: 40 }],
    });
    const r = simulate(b, s);
    // 遅くなっている間：直接の 30 が先に届いて、キューは残りの 10 だけ送る
    expect(r.ticks[10].nodes.q.processed).toBeCloseTo(10);
    expect(r.ticks[10].nodes.x.dropped).toBeCloseTo(0);
    expect(r.ticks[10].nodes.q.buffer).toBeCloseTo(20);
  });
});

describe('ステージの読み込み（届け先・名指し・名前）', () => {
  const base = {
    id: 'x', chapter: 4, title: 't', story: 't',
    traffic: { rps: 10, pattern: 'constant', ticks: 10 },
    events: [],
    availableParts: { webserver: 1, pubsub: 1 },
    prePlaced: { nodes: [{ id: 'user', type: 'user', x: 1, y: 0 }, { id: 'ship', type: 'external', x: 1, y: 5, name: '配送会社' }], edges: [] },
    goals: { successRate: 0.9, destinations: ['data', 'ship'] },
    unlockCard: null,
    quiz: { question: 'q', choices: ['a', 'b', 'c'], answer: 0, explanation: 'e' },
  };

  it('外部サービスの名前と届け先を読み込める', () => {
    const s = parseStage(base, 'x');
    expect(s.prePlaced.nodes.find((x) => x.id === 'ship')?.name).toBe('配送会社');
    expect(s.goals.destinations).toEqual(['data', 'ship']);
  });

  it('届け先に、置いていない外部サービスの id を書いたらエラー', () => {
    expect(() => parseStage({ ...base, goals: { successRate: 0.9, destinations: ['pay'] } }, 'x')).toThrow('destinations');
  });

  it('destinations と needsExternal を一緒に書いたらエラー', () => {
    expect(() => parseStage({ ...base, goals: { successRate: 0.9, destinations: ['ship'], needsExternal: true } }, 'x')).toThrow('一緒に書かない');
  });

  it('障害イベントの targetId は、置いてある部品の id にする', () => {
    expect(() => parseStage({ ...base, events: [{ tick: 1, type: 'fail', target: 'external', targetId: 'pay', count: 1 }] }, 'x')).toThrow('targetId');
  });

  it('一斉配信が使えるのに届け先を決めていなければエラー（成功を2回数えないように）', () => {
    expect(() => parseStage({ ...base, goals: { successRate: 0.9 } }, 'x')).toThrow('届け先');
  });
});

describe('リトライ（断られたらやり直す）', () => {
  const ship = { ...n('ship', 'external', 1, 5), name: '配送会社' };
  const board = (retry?: 'immediate' | 'backoff'): Board => ({
    nodes: [user, n('w', 'webserver'), ship],
    edges: [e('user', 'w'), retry ? { from: 'w', to: 'ship', retry } : e('w', 'ship')],
  });
  const s = (over: Partial<Stage> = {}) =>
    stage({ traffic: { rps: 60, pattern: 'constant', ticks: 20 }, goals: { successRate: 0.95, destinations: ['ship'] }, retryModes: ['immediate', 'backoff'], ...over });
  const blip = [{ tick: 5, type: 'fail' as const, target: 'external' as const, count: 1, duration: 1 }];

  it('やり直さなければ、断られた分は失敗', () => {
    const r = simulate(board(), s({ events: blip }));
    expect(r.successRate).toBeCloseTo(19 / 20);
  });

  it('すぐやり直すと、断られた分を次のコマにもう一度送る', () => {
    const r = simulate(board('immediate'), s({ events: blip }));
    expect(r.ticks[6].edges[edgeKey('w', 'ship')]).toBeCloseTo(120);
    expect(r.ticks[6].nodes.ship.incoming).toBeCloseTo(120);
    // 上限100を超えた20はまた断られて、次のコマでやり直す
    expect(r.ticks[7].nodes.ship.incoming).toBeCloseTo(80);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('やり直しはWebサーバーの処理量を使わない', () => {
    const r = simulate(board('immediate'), s({ events: blip }));
    expect(r.ticks[6].nodes.w.processed).toBeCloseTo(60);
  });

  it('間をあけてやり直すと、1・2・4コマ後に送る', () => {
    const down = [{ tick: 5, type: 'fail' as const, target: 'external' as const, count: 1, duration: 3 }];
    const r = simulate(board('backoff'), s({ traffic: { rps: 10, pattern: 'constant', ticks: 20 }, events: down }));
    // 5コマ目に断られた10件：6（止まってる）→ 8（戻った）で届く
    expect(r.ticks[6].nodes.ship.incoming).toBeCloseTo(10 + 10);
    expect(r.ticks[8].nodes.ship.incoming).toBeCloseTo(10 + 10 + 10);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('3回やり直してもだめなら失敗', () => {
    const down = [{ tick: 5, type: 'fail' as const, target: 'external' as const, count: 1, duration: 4 }];
    const r = simulate(board('immediate'), s({ traffic: { rps: 10, pattern: 'constant', ticks: 20 }, events: down }));
    // 5コマ目の10件は 6・7・8コマ目にやり直すけど、ずっと止まっているので失敗。
    // 6〜8コマ目の分は、戻った9コマ目のやり直しで届く
    expect(r.succeeded).toBeCloseTo(190);
    expect(r.ticks[9].nodes.ship.incoming).toBeCloseTo(10 + 30);
    expect(r.leftInRetry).toBe(0);
  });

  it('最後までやり直し待ちだった分は失敗に数える', () => {
    const down = [{ tick: 18, type: 'fail' as const, target: 'external' as const, count: 1, duration: 1 }];
    const r = simulate(board('backoff'), s({ traffic: { rps: 10, pattern: 'constant', ticks: 19 }, events: down }));
    expect(r.leftInRetry).toBeCloseTo(10);
    expect(r.successRate).toBeCloseTo(18 / 19);
  });

  it('リトライを設定できるのは、Webサーバー・一斉配信 → 外部サービスの線だけ', () => {
    const b: Board = {
      nodes: [user, n('w', 'webserver'), n('q', 'queue', 1, 3), n('db', 'database', 0, 3), ship],
      edges: [e('user', 'w'), e('w', 'q'), e('q', 'ship'), e('w', 'db')],
    };
    expect(canRetry(b, 'q', 'ship')).toBe(false);
    expect(canRetry(b, 'w', 'db')).toBe(false);
    expect(canRetry(board(), 'w', 'ship')).toBe(true);
    expect(setRetry(board(), 'w', 'ship', 'backoff').edges[1].retry).toBe('backoff');
    expect(setRetry(board('backoff'), 'w', 'ship', null).edges[1].retry).toBeUndefined();
    expect(setRetry(b, 'q', 'ship', 'immediate')).toBe(b);
  });

  it('このステージで使えないやり直し方を使ったら、クリアにならない', () => {
    const j = judge(board('backoff'), s({ retryModes: ['immediate'] }));
    expect(j.cleared).toBe(false);
    expect(j.checks.find((c) => c.key === 'parts')?.detail).toContain('間をあけてやり直す');
  });
});

describe('レート制限（外部サービスの受け付け上限）', () => {
  const ship = { ...n('ship', 'external', 1, 5), name: '配送会社', limit: 50 };
  const s = (over: Partial<Stage> = {}) =>
    stage({ traffic: { rps: 80, pattern: 'constant', ticks: 10 }, goals: { successRate: 0.95, destinations: ['ship'] }, ...over });

  it('上限を超えた分は断られる', () => {
    const r = simulate({ nodes: [user, n('w', 'webserver'), ship], edges: [e('user', 'w'), e('w', 'ship')] }, s());
    expect(r.ticks[0].nodes.ship.processed).toBe(50);
    expect(r.ticks[0].nodes.ship.dropped).toBe(30);
  });

  it('キューは上限に合わせて送る', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), n('q', 'queue', 1, 3), ship], edges: [e('user', 'w'), e('w', 'q'), e('q', 'ship')] };
    const r = simulate(b, s({ traffic: { rps: 40, pattern: 'spike', ticks: 30, spike: { start: 5, duration: 2, rps: 90 } } }));
    expect(r.ticks[5].nodes.q.processed).toBe(50);
    expect(r.ticks[5].nodes.ship.dropped).toBe(0);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('遅くなる障害があれば、上限と遅くなったときの量の小さいほうになる', () => {
    const ev = [{ tick: 0, type: 'slow' as const, target: 'external' as const, count: 1, capacity: 30 }];
    const r = simulate({ nodes: [user, n('w', 'webserver'), ship], edges: [e('user', 'w'), e('w', 'ship')] }, s({ events: ev }));
    expect(r.ticks[0].nodes.ship.processed).toBe(30);
  });
});

describe('ステージの読み込み（リトライ・上限・考え方カード）', () => {
  const base = {
    id: 'x', chapter: 4, title: 't', story: 't',
    traffic: { rps: 10, pattern: 'constant', ticks: 10 },
    events: [],
    availableParts: { webserver: 1 },
    prePlaced: {
      nodes: [{ id: 'user', type: 'user', x: 1, y: 0 }, { id: 'w', type: 'webserver', x: 1, y: 2 }, { id: 'ship', type: 'external', x: 1, y: 5, limit: 50 }],
      edges: [{ from: 'user', to: 'w' }, { from: 'w', to: 'ship', retry: 'immediate' }],
    },
    goals: { successRate: 0.9, destinations: ['ship'] },
    unlockCard: { title: 'リトライ', body: 'b' },
    retryModes: ['immediate'],
    quiz: { question: 'q', choices: ['a', 'b', 'c'], answer: 0, explanation: 'e' },
  };

  it('上限・線のリトライ・部品じゃないカードを読み込める', () => {
    const st = parseStage(base, 'x');
    expect(st.prePlaced.nodes.find((x) => x.id === 'ship')?.limit).toBe(50);
    expect(st.prePlaced.edges[1].retry).toBe('immediate');
    expect(st.unlockCard?.part).toBeUndefined();
    expect(st.retryModes).toEqual(['immediate']);
  });

  it('最初の盤面のリトライが retryModes に入っていなければエラー', () => {
    expect(() => parseStage({ ...base, retryModes: ['backoff'] }, 'x')).toThrow('retryModes');
  });

  it('リトライを設定できない線に書いたらエラー', () => {
    const prePlaced = { ...base.prePlaced, edges: [{ from: 'user', to: 'w', retry: 'immediate' }] };
    expect(() => parseStage({ ...base, prePlaced }, 'x')).toThrow('リトライを設定できるのは');
  });

  it('上限は外部サービスにだけ書ける', () => {
    const prePlaced = { nodes: [{ id: 'user', type: 'user', x: 1, y: 0 }, { id: 'w', type: 'webserver', x: 1, y: 2, limit: 50 }, { id: 'ship', type: 'external', x: 1, y: 5 }], edges: [] };
    expect(() => parseStage({ ...base, prePlaced }, 'x')).toThrow('limit');
  });
});

describe('リードレプリカ（読むのと書くのを分ける）', () => {
  const need = (writeRatio: number, rps = 100) =>
    stage({ traffic: { rps, pattern: 'constant', ticks: 10, writeRatio }, goals: { successRate: 0.95, needsData: true } });
  const db = n('db', 'database', 0, 4);
  const rp = n('rp', 'replica', 2, 4);
  const full: Board = {
    nodes: [user, n('w', 'webserver'), db, rp],
    edges: [e('user', 'w'), e('w', 'db'), e('w', 'rp'), e('db', 'rp')],
  };

  it('書くのは本体へ、読むのはリードレプリカへ', () => {
    const r = simulate(full, need(0.2));
    expect(r.ticks[0].nodes.db.incoming).toBeCloseTo(20);
    expect(r.ticks[0].nodes.rp.incoming).toBeCloseTo(80);
    expect(r.successRate).toBeCloseTo(1);
  });

  it('コピーの線には、本体が受け付けた「書く」の量が流れる（レプリカの処理量は使わない）', () => {
    const r = simulate(full, need(0.2));
    expect(r.ticks[0].edges[edgeKey('db', 'rp')]).toBeCloseTo(20);
    expect(r.ticks[0].nodes.rp.load).toBeCloseTo(80 / 150);
  });

  it('コピーの線がなければ、リードレプリカは空なので読んでも失敗', () => {
    const b: Board = { ...full, edges: [e('user', 'w'), e('w', 'db'), e('w', 'rp')] };
    const r = simulate(b, need(0.2));
    expect(r.ticks[0].nodes.rp.deadEnd).toBeCloseTo(80);
    expect(r.successRate).toBeCloseTo(0.2);
  });

  it('本体につないでいなければ、書くのは行き先がなくて失敗', () => {
    const b: Board = { ...full, edges: [e('user', 'w'), e('w', 'rp'), e('db', 'rp')] };
    const r = simulate(b, need(0.2));
    expect(r.ticks[0].nodes.w.deadEnd).toBeCloseTo(20);
    expect(r.successRate).toBeCloseTo(0.8);
  });

  it('キャッシュもあれば、読むのの8割はキャッシュ、残りがリードレプリカへ', () => {
    const b: Board = {
      nodes: [...full.nodes, n('c', 'cache', 1, 4)],
      edges: [...full.edges, e('w', 'c')],
    };
    const r = simulate(b, need(0.5));
    expect(r.ticks[0].nodes.db.incoming).toBeCloseTo(50);
    expect(r.ticks[0].nodes.c.incoming).toBeCloseTo(40);
    expect(r.ticks[0].nodes.rp.incoming).toBeCloseTo(10);
  });

  it('リードレプリカがなければ、読むのも本体へ（今までどおり）', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), db], edges: [e('user', 'w'), e('w', 'db')] };
    expect(simulate(b, need(0.2)).ticks[0].nodes.db.incoming).toBeCloseTo(100);
  });

  it('つなげるのは Webサーバー → レプリカ と データベース → レプリカ。レプリカの先にはつなげない', () => {
    const b: Board = { nodes: [user, n('w', 'webserver'), db, rp, n('c', 'cache', 1, 4)], edges: [] };
    expect(canConnect(b, 'w', 'rp').ok).toBe(true);
    expect(canConnect(b, 'db', 'rp').ok).toBe(true);
    expect(canConnect(b, 'rp', 'db').ok).toBe(false);
    expect(canConnect(b, 'db', 'c').ok).toBe(false);
  });

  it('書くの割合は0〜1で書く', () => {
    const base = {
      id: 'x', chapter: 1, title: 't', story: 't', events: [],
      traffic: { rps: 10, pattern: 'constant', ticks: 10, writeRatio: 1.5 },
      availableParts: { webserver: 1, database: 1, replica: 1 },
      prePlaced: [], goals: { successRate: 0.9, needsData: true }, unlockCard: null,
      quiz: { question: 'q', choices: ['a', 'b', 'c'], answer: 0, explanation: 'e' },
    };
    expect(() => parseStage(base, 'x')).toThrow('writeRatio');
  });
});
