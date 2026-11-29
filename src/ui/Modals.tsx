import { useEffect, useRef, useState } from 'react';
import { ALLOWED_TARGETS, MAX_RETRIES, PARTS, RETRY_INFO } from '../sim/parts';
import type { PartType, Quiz, RetryMode, UnlockCard } from '../sim/types';

export function PartCard({ card, onClose }: { card: UnlockCard; onClose: () => void }) {
  // part がないカードは、部品ではなく考え方（リトライなど）のカード
  if (!card.part) {
    return (
      <div className="overlay" role="dialog" aria-modal="true" aria-label={`新しい考え方：${card.title}`} onClick={onClose}>
        <div className="sheet card" onClick={(e) => e.stopPropagation()}>
          <p className="card-kicker">新しい考え方</p>
          <h2><span className="card-icon">💡</span>{card.title}</h2>
          <p>{card.body}</p>
          <button className="primary wide" onClick={onClose}>わかった</button>
        </div>
      </div>
    );
  }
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
          <div><dt>月額</dt><dd>{card.part === 'external' ? '0円（よその会社の持ち物）' : `${spec.monthlyCost.toLocaleString('ja-JP')}円（架空）`}</dd></div>
        </dl>
        {spec.aws && spec.gcp && (
          <p className="cloud-names">AWS：{spec.aws} ／ GCP：{spec.gcp}</p>
        )}
        <button className="primary wide" onClick={onClose}>わかった</button>
      </div>
    </div>
  );
}

/** そのステージで使える部品の性能を、いつでも見返せる一覧 */
export function PartList({ parts, card, retryModes, onClose }: { parts: PartType[]; card: UnlockCard | null; retryModes: RetryMode[]; onClose: () => void }) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="部品の一覧" onClick={onClose}>
      <div className="sheet card part-list" onClick={(e) => e.stopPropagation()}>
        <h2>部品の一覧</h2>
        <p className="part-list-lead">このステージで使える部品だよ。金額は架空。</p>
        <ul>
          {parts.map((t) => {
            const spec = PARTS[t];
            // このステージで使えない部品は、つなげる先に出さない（まだ習っていない部品が出ないように）
            const targets = ALLOWED_TARGETS[t].filter((x) => parts.includes(x)).map((x) => PARTS[x].name);
            const isNew = card?.part === t;
            return (
              <li key={t} className="part-entry">
                <h3>
                  <span className="card-icon">{spec.icon}</span>
                  {spec.name}
                  {isNew && <span className="new-badge">NEW</span>}
                </h3>
                <p className="part-role">{spec.role}</p>
                {isNew && <p>{card.body}</p>}
                <dl className="card-spec">
                  {t !== 'user' && (
                    <>
                      <div><dt>{t === 'queue' ? 'ためられる量' : '処理できる量'}</dt><dd>{t === 'queue' ? `${spec.capacity}件まで` : `1秒に${spec.capacity}件まで`}</dd></div>
                      <div><dt>月額</dt><dd>{t === 'external' ? '0円（よその会社の持ち物）' : `${spec.monthlyCost.toLocaleString('ja-JP')}円`}</dd></div>
                    </>
                  )}
                  <div><dt>動き方</dt><dd>{spec.behavior}</dd></div>
                  <div><dt>つなげる先</dt><dd>{targets.length > 0 ? targets.join('、') : ALLOWED_TARGETS[t].length === 0 ? 'なし（終点）' : 'このステージではなし'}</dd></div>
                </dl>
                {spec.aws && spec.gcp && <p className="cloud-names">AWS：{spec.aws} ／ GCP：{spec.gcp}</p>}
              </li>
            );
          })}
          {retryModes.length > 0 && (
            <li className="part-entry">
              <h3>
                <span className="card-icon">↻</span>
                リトライ（線の設定）
                {card && !card.part && card.title.includes('リトライ') && <span className="new-badge">NEW</span>}
              </h3>
              <p className="part-role">相手に断られたときに、もう一度送る。部品じゃないのでお金はかからない</p>
              <dl className="card-spec">
                <div><dt>設定できる線</dt><dd>Webサーバー・一斉配信 → 外部サービスの線。線をタップして選ぶ</dd></div>
                {retryModes.map((m) => (
                  <div key={m}><dt>{RETRY_INFO[m].name}</dt><dd>{RETRY_INFO[m].behavior}</dd></div>
                ))}
                <div><dt>やり直す回数</dt><dd>{MAX_RETRIES}回まで。最後までやり直し待ちだった分も失敗</dd></div>
              </dl>
            </li>
          )}
        </ul>
        <button className="primary wide" onClick={onClose}>閉じる</button>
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
