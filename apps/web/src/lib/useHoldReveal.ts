import { useCallback, useEffect, useRef, useState } from 'react';

/** Сколько держать палец, чтобы открыть карту: не меньше 800 мс (§4.5 P-3). */
export const HOLD_TO_REVEAL_MS = 800;

/** Карта скрывается сама через 20 секунд. */
export const AUTO_HIDE_MS = 20_000;

export interface HoldRevealOptions {
  /** Удержание включено; false — открытие недоступно (нужен повтор по разрешению). */
  enabled: boolean;
  /** Вызывается по завершении удержания; true — показать карту. */
  onReveal: (holdMs: number) => Promise<boolean>;
  holdMs?: number;
  /** Через сколько скрыть карту; null — не скрывать автоматически. */
  autoHideMs?: number | null;
}

export interface HoldReveal {
  pressing: boolean;
  visible: boolean;
  /** Момент показа — для водяного знака. */
  viewedAt: number | null;
  start(): void;
  cancel(): void;
  hide(): void;
}

/**
 * Удержание для показа секрета: pointerdown запускает таймер, уход пальца
 * или `visibilitychange` его отменяют. Само открытие подтверждает сервер.
 */
export function useHoldReveal({
  enabled,
  onReveal,
  holdMs = HOLD_TO_REVEAL_MS,
  autoHideMs = AUTO_HIDE_MS,
}: HoldRevealOptions): HoldReveal {
  const [pressing, setPressing] = useState(false);
  const [visible, setVisible] = useState(false);
  const [viewedAt, setViewedAt] = useState<number | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStartedAt = useRef(0);
  const mounted = useRef(true);

  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);

  const clearHide = useCallback(() => {
    if (hideTimer.current !== null) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearHide();
    setVisible(false);
    setViewedAt(null);
  }, [clearHide]);

  const cancel = useCallback(() => {
    clearHold();
    setPressing(false);
  }, [clearHold]);

  const start = useCallback(() => {
    if (!enabled || visible || holdTimer.current !== null) {
      return;
    }
    pressStartedAt.current = Date.now();
    setPressing(true);
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      if (!mounted.current) {
        return;
      }
      setPressing(false);
      const heldFor = Date.now() - pressStartedAt.current;
      void onReveal(heldFor).then((ok) => {
        if (!mounted.current || !ok) {
          return;
        }
        setVisible(true);
        setViewedAt(Date.now());
        if (autoHideMs !== null) {
          hideTimer.current = setTimeout(() => {
            if (mounted.current) {
              hide();
            }
          }, autoHideMs);
        }
      });
    }, holdMs);
  }, [autoHideMs, enabled, hide, holdMs, onReveal, visible]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearHold();
      clearHide();
    };
  }, [clearHold, clearHide]);

  // Сворачивание вкладки, потеря фокуса или блокировка экрана мгновенно прячут секрет.
  useEffect(() => {
    const hideSecret = (): void => {
      hide();
    };
    const onVisibilityChange = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        hide();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', hideSecret);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', hideSecret);
    };
  }, [hide]);

  return { pressing, visible, viewedAt, start, cancel, hide };
}
