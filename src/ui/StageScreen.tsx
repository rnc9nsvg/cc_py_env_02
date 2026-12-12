import { useEffect, useMemo, useRef, useState } from 'react';
import { ALLOWED_TARGETS, FIXED_PARTS, PARTS, PLACEABLE_PARTS, RETRY_INFO } from '../sim/parts';
import { addEdge, addNode, canConnect, canRetry, countParts, monthlyCost, nodeAt, nodeName, removeEdge, removeNode, setRetry } from '../sim/board';
import { destinationLabel, judge, yen, type Judgement } from '../sim/judge';
import type { Board, PlaceablePartType, RetryMode, Stage, StageEvent } from '../sim/types';
import { BoardView, type Selection } from './BoardView';
import { peakStats, usePlayback } from './usePlayback';
import { PartCard, PartList, QuizSheet } from './Modals';

interface Props {
  stage: Stage;
  /** 保存してあった組みかけの盤面。なければ null（最初の状態から始める） */
  savedBoard: Board | null;
  /** 盤面が変わったとき（保存に使う） */
  onBoardChange: (board: Board) => void;
  isLast: boolean;
  showCardOnStart: boolean;
  onCardSeen: () => void;
  onCleared: () => void;
  onNext: () => void;
  onBack: () => void;
}

type Phase = 'edit' | 'running' | 'result' | 'quiz';

const pct = (v: number) => `${Math.floor(v * 1000) / 10}%`;

/** お題の欄に出す障害イベントの説明 */
function eventText(ev: StageEvent, board: Board): string {
  // 名指しされた部品か、その種類の部品が1つしかなければ、その部品の名前（配送会社など）を出す
  const sameType = board.nodes.filter((n) => n.type === ev.target);
  const named = ev.targetId !== undefined
    ? board.nodes.find((n) => n.id === ev.targetId)
    : ev.target === 'external' && sameType.length === 1 ? sameType[0] : undefined;
  const name = named ? nodeName(named) : PARTS[ev.target].name;
  const who = named || ev.target === 'external' ? name : `${name}${ev.count}台`;
  if (ev.type === 'slow') {
    const span = ev.duration !== undefined ? `${ev.tick}コマ目から${ev.duration}コマの間` : `${ev.tick}コマ目から`;
    return `${span}、${who}が遅くなる（1秒に${ev.capacity}件まで）`;
  }
  return `${ev.tick}コマ目に${who}が止まる${ev.duration !== undefined ? `（${ev.duration}コマで戻る）` : ''}`;
}

export function StageScreen({ stage, savedBoard, onBoardChange, isLast, showCardOnStart, onCardSeen, onCleared, onNext, onBack }: Props) {
  const [board, setBoard] = useState<Board>(savedBoard ?? stage.prePlaced);
  const [placing, setPlacing] = useState<PlaceablePartType | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [message, setMessage] = useState<string | null>(savedBoard ? '前回の続きだよ。最初からにするなら「やり直す」' : null);
  const [phase, setPhase] = useState<Phase>('edit');
  const [result, setResult] = useState<Judgement | null>(null);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [cardOpen, setCardOpen] = useState(showCardOnStart && stage.unlockCard !== null);
  const [storyOpen, setStoryOpen] = useState(true);
  const [listOpen, setListOpen] = useState(false);

  const counts = countParts(board);
  const cost = monthlyCost(board);
  const palette = PLACEABLE_PARTS.filter((t) => (stage.availableParts[t] ?? 0) > 0);
  // 最初から置いてある、消せない部品（ユーザー・外部サービス）。部品の一覧に出す
  const fixedInStage = FIXED_PARTS.filter((t) => t === 'user' || stage.prePlaced.nodes.some((n) => n.type === t));
  const remaining = (t: PlaceablePartType) => (stage.availableParts[t] ?? 0) - (counts[t] ?? 0);

  const finish = () => {
    setPhase('result');
    if (result?.cleared) onCleared();
  };
  const { frame, tickIndex } = usePlayback(phase === 'running' ? result!.sim : null, speed, finish);
  const peak = useMemo(() => (result && phase !== 'running' ? peakStats(result.sim) : null), [result, phase]);

  // 実行中は盤面、終わったら結果カード、クリア後はクイズが画面に入るようにスクロールする。
  // 盤面の下に出るだけだと、スマホでは画面の外になって気づけないため。
  const boardRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const quizRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = phase === 'running' ? boardRef.current : phase === 'result' ? resultRef.current : phase === 'quiz' ? quizRef.current : null;
    if (!target) return;
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: phase === 'running' ? 'start' : 'nearest' });
  }, [phase]);

  const backToEdit = () => {
    if (phase === 'result' || phase === 'quiz') {
      setPhase('edit');
      setResult(null);
    }
  };

  const edit = (next: Board) => {
    backToEdit();
    setBoard(next);
    onBoardChange(next);
  };

  const onCell = (x: number, y: number) => {
    const n = nodeAt(board, x, y);
    if (n) return onNode(n.id);
    if (placing) {
      if (remaining(placing) <= 0) {
        setMessage(`${PARTS[placing].name}はもう置けない（${stage.availableParts[placing]}個まで）`);
        setPlacing(null);
        return;
      }
      const next = addNode(board, placing, x, y);
      edit(next);
      setMessage(null);
      if (remaining(placing) - 1 <= 0) setPlacing(null);
      return;
    }
    setSelection(null);
    setMessage(null);
  };

  const onNode = (id: string) => {
    setPlacing(null);
    if (selection?.kind === 'node' && selection.id !== id) {
      const check = canConnect(board, selection.id, id);
      if (check.ok) {
        edit(addEdge(board, selection.id, id));
        setSelection(null);
        setMessage('つないだよ');
      } else {
        setSelection({ kind: 'node', id });
        setMessage(`つなげなかった：${check.reason}`);
      }
      return;
    }
    if (selection?.kind === 'node' && selection.id === id) {
      setSelection(null);
      setMessage(null);
      return;
    }
    setSelection({ kind: 'node', id });
    setMessage(null);
  };

  const onEdge = (from: string, to: string) => {
    setPlacing(null);
    setSelection({ kind: 'edge', from, to });
    setMessage(null);
  };

  const onDelete = () => {
    if (!selection) return;
    if (selection.kind === 'node') edit(removeNode(board, selection.id));
    else edit(removeEdge(board, selection.from, selection.to));
    setSelection(null);
    setMessage('消したよ');
  };

  const onRun = () => {
    setPlacing(null);
    setSelection(null);
    setMessage(null);
    setResult(judge(board, stage));
    setPhase('running');
  };

  const onReset = () => {
    edit(stage.prePlaced);
    setSelection(null);
    setPlacing(null);
    setMessage('最初の状態に戻したよ');
  };

  const selectedNode = selection?.kind === 'node' ? board.nodes.find((n) => n.id === selection.id) : undefined;
  const retryModes = stage.retryModes ?? [];
  const selectedEdge = selection?.kind === 'edge' ? board.edges.find((e) => e.from === selection.from && e.to === selection.to) : undefined;
  const retryEditable = selectedEdge !== undefined && retryModes.length > 0 && canRetry(board, selectedEdge.from, selectedEdge.to);

  const onRetry = (mode: RetryMode | null) => {
    if (!selectedEdge) return;
    edit(setRetry(board, selectedEdge.from, selectedEdge.to, mode));
    setMessage(mode ? `「${RETRY_INFO[mode].name}」にしたよ` : 'やり直さないようにしたよ');
  };

  let guide: string;
  if (message) guide = message;
  else if (placing) guide = `置きたいマスをタップしてね（${PARTS[placing].name}：あと${remaining(placing)}個）`;
  else if (selectedNode) {
    const name = nodeName(selectedNode);
    const fixed = FIXED_PARTS.includes(selectedNode.type);
    if (ALLOWED_TARGETS[selectedNode.type].length === 0) {
      guide = fixed ? `${name}は終点。最初から置いてある部品なので消せない` : `${name}は終点。消すなら下の「削除」`;
    } else {
      guide = `${name}を選択中。つなぎ先の部品をタップ`;
    }
  } else if (selection?.kind === 'edge') {
    guide = retryEditable ? '線を選択中。断られたときのやり直し方を選ぶか、消すなら「削除」' : '線を選択中。消すなら下の「削除」';
  }
  else guide = '部品をタップして選ぶ → 別の部品をタップでつながるよ';

  const g = stage.goals;
  const running = phase === 'running';

  return (
    <div className="screen">
      <header className="topbar">
        <button className="ghost" onClick={onBack} aria-label="ステージ一覧へ">← 一覧</button>
        <div className="topbar-title">
          <span className="stage-no">{stage.id}</span>
          <span className="topbar-text">{stage.title}</span>
        </div>
      </header>

      <section className="mission">
        <button className="mission-toggle" onClick={() => setStoryOpen(!storyOpen)} aria-expanded={storyOpen}>
          お題 {storyOpen ? '▲' : '▼'}
        </button>
        {storyOpen && (
          <>
            <p className="story">{stage.story}</p>
            {stage.hint && <p className="hint">💡 {stage.hint}</p>}
          </>
        )}
        <ul className="goals">
          <li>ユーザー {stage.traffic.rps} rps{stage.traffic.pattern === 'spike' && stage.traffic.spike ? `（${stage.traffic.spike.start}コマ目から${stage.traffic.spike.duration}コマだけ ${stage.traffic.spike.rps} rps）` : ''}</li>
          {stage.traffic.writeRatio !== undefined && (
            <li>読む {Math.round((1 - stage.traffic.writeRatio) * 100)}%・書く {Math.round(stage.traffic.writeRatio * 100)}%</li>
          )}
          <li>成功率 {pct(g.successRate)} 以上</li>
          {g.needsData && <li>データまで届けて成功</li>}
          {g.needsExternal && <li>外部サービスまで届けて成功</li>}
          {g.destinations && (
            <li>届け先：{g.destinations.map((d) => destinationLabel(d, stage.prePlaced)).join('・')}（全部に届けて成功）</li>
          )}
          {g.maxMonthlyCost !== undefined && <li>月額 {yen(g.maxMonthlyCost)} 以内</li>}
          {stage.prePlaced.nodes.filter((n) => n.limit !== undefined).map((n) => (
            <li key={`limit-${n.id}`} className="goal-event">🚦 {nodeName(n)}は1秒に{n.limit}件まで（超えた分は断られる）</li>
          ))}
          {stage.events.map((ev, i) => (
            <li key={i} className="goal-event">⚠️ {eventText(ev, stage.prePlaced)}</li>
          ))}
        </ul>
      </section>

      <div className="board-wrap" ref={boardRef}>
        <BoardView
          board={board}
          selection={selection}
          placing={placing !== null}
          playback={frame}
          peak={peak}
          onCell={onCell}
          onNode={onNode}
          onEdge={onEdge}
        />
        <div className="board-status">
          <span>月額 <b className={g.maxMonthlyCost !== undefined && cost > g.maxMonthlyCost ? 'bad' : ''}>{yen(cost)}</b></span>
          {running && result && <span>コマ {tickIndex + 1}/{result.sim.ticks.length}</span>}
          <span className="legend"><i className="sw sw-ok" />余裕 <i className="sw sw-warn" />ギリギリ <i className="sw sw-over" />あふれ</span>
        </div>
      </div>

      {phase === 'edit' && (
        <>
          <p className="guide" role="status">{guide}</p>
          {retryEditable && selectedEdge && (
            <div className="retry-choice" role="group" aria-label="断られたときのやり直し方">
              <button className={!selectedEdge.retry ? 'choice active' : 'choice'} onClick={() => onRetry(null)}>やり直さない</button>
              {retryModes.map((m) => (
                <button key={m} className={selectedEdge.retry === m ? 'choice active' : 'choice'} onClick={() => onRetry(m)}>
                  {RETRY_INFO[m].name}
                </button>
              ))}
            </div>
          )}
          <div className="palette" role="toolbar" aria-label="部品パレット">
            {palette.map((t) => (
              <button
                key={t}
                className={`part-btn${placing === t ? ' active' : ''}`}
                disabled={remaining(t) <= 0}
                onClick={() => {
                  setSelection(null);
                  setMessage(null);
                  setPlacing(placing === t ? null : t);
                }}
              >
                <span className="part-icon">{PARTS[t].icon}</span>
                <span className="part-name">{PARTS[t].label.join('')}</span>
                <span className="part-spec">{PARTS[t].short}</span>
                <span className="part-meta">{PARTS[t].monthlyCost / 10000}万円・のこり{remaining(t)}</span>
              </button>
            ))}
          </div>
          <div className="actions">
            {selection && !(selectedNode && FIXED_PARTS.includes(selectedNode.type)) ? (
              <button className="danger" onClick={onDelete}>削除</button>
            ) : (
              <button className="ghost" onClick={onReset}>やり直す</button>
            )}
            <button className="ghost" onClick={() => setListOpen(true)}>部品の一覧</button>
            <button className="primary" onClick={onRun}>▶ 実行</button>
          </div>
        </>
      )}

      {running && (
        <div className="actions">
          <button className="ghost" onClick={() => setSpeed(speed === 1 ? 2 : 1)}>{speed === 1 ? '2倍にする' : '普通にもどす'}</button>
          <button className="primary" onClick={finish}>スキップ ⏭</button>
        </div>
      )}

      {phase === 'result' && result && (
        <section ref={resultRef} className={`result ${result.cleared ? 'clear' : 'miss'}`}>
          <h2>{result.cleared ? 'クリア！' : 'まだクリアじゃない'}</h2>
          <p className="result-summary">
            {Math.round(result.sim.total).toLocaleString()}件中 {Math.round(result.sim.succeeded).toLocaleString()}件 成功
            {result.sim.leftInQueue > 0.5 && `（キューに${Math.round(result.sim.leftInQueue)}件残ったまま）`}
            {result.sim.leftInRetry > 0.5 && `（やり直し待ちのまま${Math.round(result.sim.leftInRetry)}件）`}
          </p>
          <ul className="checks">
            {result.checks.map((c) => (
              <li key={c.key} className={c.ok ? 'ok' : 'ng'}>
                <span>{c.ok ? '✅' : '❌'} {c.label}</span>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
          {!result.cleared && <p className="hint">赤くなった部品が、あふれたり行き止まりになったりした場所だよ。</p>}
          <div className="actions">
            <button className="ghost" onClick={backToEdit}>構成を直す</button>
            {result.cleared && <button className="primary" onClick={() => setPhase('quiz')}>クイズへ</button>}
          </div>
        </section>
      )}

      {phase === 'quiz' && (
        <div ref={quizRef}>
          <QuizSheet quiz={stage.quiz} isLast={isLast} onNext={onNext} onBack={onBack} />
        </div>
      )}

      {listOpen && <PartList parts={[...fixedInStage, ...palette]} card={stage.unlockCard} retryModes={retryModes} onClose={() => setListOpen(false)} />}

      {cardOpen && stage.unlockCard && (
        <PartCard
          card={stage.unlockCard}
          onClose={() => {
            setCardOpen(false);
            onCardSeen();
          }}
        />
      )}
    </div>
  );
}
