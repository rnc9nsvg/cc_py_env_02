import { useState } from 'react';
import { STAGES } from './stages';
import { loadProgress, saveProgress, type Progress } from './storage';
import { StageSelect } from './ui/StageSelect';
import { StageScreen } from './ui/StageScreen';

export function App() {
  const [progress, setProgress] = useState<Progress>(loadProgress);
  const [current, setCurrent] = useState<number | null>(null);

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
  return (
    <StageScreen
      key={stage.id}
      stage={stage}
      isLast={current === STAGES.length - 1}
      showCardOnStart={!progress.seenCards.includes(stage.id)}
      onCardSeen={() => update((p) => (p.seenCards.includes(stage.id) ? p : { ...p, seenCards: [...p.seenCards, stage.id] }))}
      onCleared={() => update((p) => (p.cleared.includes(stage.id) ? p : { ...p, cleared: [...p.cleared, stage.id] }))}
      onNext={() => open(current + 1)}
      onBack={() => open(null)}
    />
  );
}
