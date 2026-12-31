import { useEffect, useState, type ReactNode } from 'react';

/** На телефоне секция свёрнута при первом открытии страницы. */
export function ResponsiveDisclosure({ title, children }: { title: string; children: ReactNode }) {
  const [wide, setWide] = useState(() =>
    typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(min-width: 481px)').matches,
  );
  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia('(min-width: 481px)');
    const update = () => setWide(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return (
    <details className="disclosure-panel" open={wide}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}
