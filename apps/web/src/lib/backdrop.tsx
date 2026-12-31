import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Backdrop = 'classic' | 'city' | 'table';
const KEY = 'mafia.ui.backdrop';
const BackdropContext = createContext<{ backdrop: Backdrop; setBackdrop: (value: Backdrop) => void }>({
  backdrop: 'classic', setBackdrop: () => undefined,
});

function loadBackdrop(): Backdrop {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'city' || value === 'table' ? value : 'classic';
  } catch {
    return 'classic';
  }
}

export function BackdropProvider({ children }: { children: ReactNode }) {
  const [backdrop, setBackdrop] = useState<Backdrop>(loadBackdrop);
  useEffect(() => {
    document.documentElement.dataset.backdrop = backdrop;
    try {
      window.localStorage.setItem(KEY, backdrop);
    } catch {
      // Выбор остаётся доступным до закрытия страницы.
    }
    return () => { delete document.documentElement.dataset.backdrop; };
  }, [backdrop]);
  return <BackdropContext.Provider value={{ backdrop, setBackdrop }}>{children}</BackdropContext.Provider>;
}

export function useBackdrop() {
  return useContext(BackdropContext);
}
