import { useEffect, useRef } from 'react';
import type { CheckResultPayload } from '../api/protocol';
import { checkAnswerLabel } from '../lib/phases';

export const CHECK_AUTO_HIDE_MS = 20_000;

interface CheckAnswerBannerProps {
  check: CheckResultPayload;
  onDismiss: () => void;
  autoHideMs?: number;
}

/**
 * P-7: ответ проверки видит только проверяющий. Через 20 секунд экран
 * закрывается сам, чтобы ответ не остался на виду у соседей.
 */
export function CheckAnswerBanner({
  check,
  onDismiss,
  autoHideMs = CHECK_AUTO_HIDE_MS,
}: CheckAnswerBannerProps) {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const timer = setTimeout(() => {
      dismissRef.current();
    }, autoHideMs);
    return () => {
      clearTimeout(timer);
    };
  }, [check.phaseId, check.targetSeat, check.answer, autoHideMs]);

  return (
    <section className="panel check-answer-panel" role="status" aria-labelledby="check-answer-title">
      <p className="eyebrow">Только для вас</p>
      <h2 id="check-answer-title">Результат проверки</h2>
      <p className="check-answer-target">Игрок №{check.targetSeat}</p>
      <p className="check-answer-value">{checkAnswerLabel(check.answer)}</p>
      <p className="hint">Не показывайте экран соседям: ответ скроется через 20 секунд.</p>
      <button type="button" className="button button-secondary" onClick={onDismiss}>
        Понятно
      </button>
    </section>
  );
}
