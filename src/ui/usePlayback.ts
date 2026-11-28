// シミュレーション結果を1コマずつ再生する。
import { useEffect, useRef, useState } from 'react';
import type { NodeTickStat, SimResult } from '../sim/types';
import type { Playback } from './BoardView';

const TICK_MS = 500;

export function usePlayback(sim: SimResult | null, speed: 1 | 2, onDone: () => void) {
  const [frame, setFrame] = useState<Playback | null>(null);
  const [tickIndex, setTickIndex] = useState(0);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (!sim || sim.ticks.length === 0) {
      setFrame(null);
      return;
    }
    let raf = 0;
    let elapsed = 0; // コマ単位の経過
    let last = performance.now();
    const step = (now: number) => {
      // 最初のコマに渡される時刻は、再生を始めた時刻より少し前のことがある。
      // そのままだと経過がマイナスになってコマ番号が -1 になるので、0 より小さくしない。
      elapsed += (Math.max(0, now - last) / TICK_MS) * speedRef.current;
      last = now;
      const i = Math.floor(elapsed);
      if (i >= sim.ticks.length) {
        setFrame(null);
        doneRef.current();
        return;
      }
      setTickIndex(i);
      setFrame({ tick: sim.ticks[i], progress: elapsed - i });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [sim]);

  return { frame, tickIndex };
}

/** 各部品について、再生中にいちばん負荷が高かったコマの状態を集める */
export function peakStats(sim: SimResult): Record<string, NodeTickStat> {
  const peak: Record<string, NodeTickStat> = {};
  for (const t of sim.ticks) {
    for (const [id, s] of Object.entries(t.nodes)) {
      const cur = peak[id];
      const worse = !cur || (s.down && !cur.down) || (!cur.down && (s.load > cur.load || s.dropped + s.deadEnd > cur.dropped + cur.deadEnd));
      if (worse) peak[id] = { ...s };
      // 行き止まりで捨てられた分があったら、色で分かるようにあふれ扱いにする
      if (s.deadEnd > 0.5 && !peak[id].down) peak[id] = { ...peak[id], deadEnd: Math.max(peak[id].deadEnd, s.deadEnd), load: Math.max(peak[id].load, 1.01) };
    }
  }
  return peak;
}
