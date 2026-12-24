import { useEffect, useState } from 'react';

function remainingSeconds(deadlineAt: number | null): number {
  if (deadlineAt === null) {
    return 0;
  }
  return Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000));
}

/**
 * Секунды до дедлайна фазы. Тикает раз в секунду, чтобы пульт ведущего
 * показывал обратный отсчёт; по нулю останавливается.
 */
export function useCountdown(deadlineAt: number | null): number {
  const [seconds, setSeconds] = useState(() => remainingSeconds(deadlineAt));

  useEffect(() => {
    setSeconds(remainingSeconds(deadlineAt));
    if (deadlineAt === null) {
      return;
    }
    const timer = setInterval(() => {
      const next = remainingSeconds(deadlineAt);
      setSeconds(next);
      if (next <= 0) {
        clearInterval(timer);
      }
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [deadlineAt]);

  return seconds;
}
