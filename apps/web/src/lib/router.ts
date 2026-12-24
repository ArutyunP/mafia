import { useEffect, useState } from 'react';

/** Мини-маршрутизация на History API: без внешних зависимостей. */
export interface Route {
  path: string;
  params: URLSearchParams;
}

export function currentRoute(): Route {
  if (typeof window === 'undefined') {
    return { path: '/', params: new URLSearchParams() };
  }
  return {
    path: window.location.pathname,
    params: new URLSearchParams(window.location.search),
  };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(currentRoute);

  useEffect(() => {
    const onChange = (): void => setRoute(currentRoute());
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);

  return route;
}

export function navigate(to: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === to) {
    return;
  }
  window.history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Меняет адрес без добавления записи в историю (например, после смены кода). */
export function replaceUrl(to: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.history.replaceState(null, '', to);
}
