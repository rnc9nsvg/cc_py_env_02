import { useEffect, useRef, useState } from 'react';
import { PARTS } from '../sim/parts';
import type { Quiz, UnlockCard } from '../sim/types';

export function PartCard({ card, onClose }: { card: UnlockCard; onClose: () => void }) {
  const spec = PARTS[card.part];
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`新しい部品：${card.title}`} onClick={onClose}>
      <div className="sheet card" onClick={(e) => e.stopPropagation()}>
        <p className="card-kicker">新しい部品</p>
        <h2><span className="card-icon">{spec.icon}</span>{card.title}</h2>
        <p>{card.body}</p>
        <dl className="card-spec">
          <div><dt>役割</dt><dd>{spec.role}</dd></div>
          <div><dt>{card.part === 'queue' ? 'ためられる量' : '処理できる量'}</dt><dd>{card.part === 'queue' ? `${spec.capacity}件まで` : `1秒に${spec.capacity}件まで`}</dd></div>
          <div><dt>月額</dt><dd>{spec.monthlyCost.toLocaleString('ja-JP')}円（架空）</dd></div>
        </dl>
        {spec.aws && spec.gcp && (
          <p className="cloud-names">AWS：{spec.aws} ／ GCP：{spec.gcp}</p>
        )}
        <button className="primary wide" onClick={onClose}>わかった</button>
      </div>
    </div>
  );
}

export function QuizSheet({ quiz, isLast, onNext, onBack }: { quiz: Quiz; isLast: boolean; onNext: () => void; onBack: () => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  const answered = picked !== null;
  // 答えたら、解説と「次のステージへ」ボタンが画面に入るようにスクロールする
  const explainRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!answered || !explainRef.current) return;
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    explainRef.current.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'nearest' });
  }, [answered]);
  return (
    <section className="quiz" aria-label="クイズ">
      <h2>{quiz.question}</h2>
      <ol className="choices">
        {quiz.choices.map((c, i) => {
          const state = !answered ? '' : i === quiz.answer ? ' right' : i === picked ? ' wrong' : ' dim';
          return (
            <li key={i}>
              <button className={`choice${state}`} disabled={answered} onClick={() => setPicked(i)}>
                {c}
              </button>
            </li>
          );
        })}
      </ol>
      {answered && (
        <div className="explain" ref={explainRef}>
          <p className="verdict">{picked === quiz.answer ? '⭕ 正解' : '❌ ちがうよ。正解は緑のやつ'}</p>
          <p>{quiz.explanation}</p>
          <button className="primary wide" onClick={isLast ? onBack : onNext}>{isLast ? 'ステージ一覧へ' : '次のステージへ'}</button>
        </div>
      )}
    </section>
  );
}
