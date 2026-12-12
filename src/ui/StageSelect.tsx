import type { Stage } from '../sim/types';

const CHAPTERS: Record<number, { name: string; desc: string }> = {
  1: { name: '第1章 つなぐ', desc: '部品を置いてつなぎ、リクエストを最後まで通す' },
  2: { name: '第2章 条件を満たす', desc: 'お金・速さ・落ちにくさの条件をクリアする' },
  3: { name: '第3章 直す', desc: 'ダメな構成の弱点を見つけて直す' },
  4: { name: '第4章 連携する', desc: 'よその会社のシステムとつなぐ。複数の相手に届ける、相手が止まっても困らない作りにする、断られたらやり直す、相手の決まりに合わせる' },
};

interface Props {
  stages: Stage[];
  cleared: Set<string>;
  onPick: (index: number) => void;
}

export function StageSelect({ stages, cleared, onPick }: Props) {
  const chapters = [...new Set(stages.map((s) => s.chapter))];
  return (
    <div className="screen">
      <header className="hero">
        <h1>アーキテクチャ<br />学習パズル</h1>
        <p>部品を置いて、つないで、動かして。構成図の「なんでここにあるの？」が言えるようになろう。</p>
        <p className="progress-line">クリア {stages.filter((s) => cleared.has(s.id)).length} / {stages.length}</p>
      </header>
      {chapters.map((ch) => (
        <section key={ch} className="chapter">
          <h2>{CHAPTERS[ch]?.name ?? `第${ch}章`}</h2>
          <p className="chapter-desc">{CHAPTERS[ch]?.desc}</p>
          <ul className="stage-list">
            {stages.map((s, i) => {
              if (s.chapter !== ch) return null;
              const locked = i > 0 && !cleared.has(stages[i - 1].id) && !cleared.has(s.id);
              const done = cleared.has(s.id);
              return (
                <li key={s.id}>
                  <button className={`stage-item${done ? ' done' : ''}`} disabled={locked} onClick={() => onPick(i)}>
                    <span className="stage-no">{s.id}</span>
                    <span className="stage-title">{s.title}</span>
                    <span className="stage-mark" aria-label={done ? 'クリア済み' : locked ? 'まだ遊べない' : ''}>{done ? '✓' : locked ? '🔒' : '›'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <footer className="foot">金額や性能はすべて架空の数字だよ。進み具合と組みかけの構成は、このブラウザに保存される。</footer>
    </div>
  );
}
