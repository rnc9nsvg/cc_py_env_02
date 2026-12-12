import { useMemo, useState } from 'react';
import { STAGES } from './stages';
import { restoreBoard } from './stages/schema';
import { loadProgress, loadSavedBoard, saveBoard, saveProgress, type Progress } from './storage';
import type { Board } from './sim/types';
import { StageSelect } from './ui/StageSelect';
import { StageScreen } from './ui/StageScreen';

export function App() {
  const [progress, setProgress] = useState<Progress>(loadProgress);
  const [current, setCurrent] = useState<number | null>(null);
  // ステージを開いたときに、保存してある組みかけの盤面を読み込む（今のステージに合わなければ使わない）
  const savedBoard = useMemo(
    () => (current === null ? null : restoreBoard(loadSavedBoard(STAGES[current].id), STAGES[current])),
    [current],
  );

  const update = (fn: (p: Progress) => Progress) =>
    setProgress((p) => {
      const next = fn(p);
      saveProgress(next);
      return next;
    });

  const open = (i: number | null) => {
    setCurrent(i);
    window.scrollTo(0, 0);
  };

  if (current === null) {
    return <StageSelect stages={STAGES} cleared={new Set(progress.cleared)} onPick={open} />;
  }

  const stage = STAGES[current];
  // 盤面が変わるたびに保存する。最初の状態に戻ったときは、保存を消す
  const onBoardChange = (b: Board) =>
    saveBoard(stage.id, JSON.stringify(b) === JSON.stringify(stage.prePlaced) ? null : b);
  return (
    <StageScreen
      key={stage.id}
      stage={stage}
      savedBoard={savedBoard}
      onBoardChange={onBoardChange}
      isLast={current === STAGES.length - 1}
      showCardOnStart={!progress.seenCards.includes(stage.id)}
      onCardSeen={() => update((p) => (p.seenCards.includes(stage.id) ? p : { ...p, seenCards: [...p.seenCards, stage.id] }))}
      onCleared={() => update((p) => (p.cleared.includes(stage.id) ? p : { ...p, cleared: [...p.cleared, stage.id] }))}
      onNext={() => open(current + 1)}
      onBack={() => open(null)}
    />
  );
}
