import { useEffect } from 'react';
import { navigate, useRoute } from './lib/router';
import { HomePage } from './pages/HomePage';
import { HostPage } from './pages/HostPage';
import { PlayerPage } from './pages/PlayerPage';
import { BackdropProvider } from './lib/backdrop';

/** Клиентская маршрутизация: `/`, `/host`, `/play?room=CODE`. */
export function App() {
  return <BackdropProvider><RoutedPage /></BackdropProvider>;
}

function RoutedPage() {
  const route = useRoute();

  if (route.path === '/host') {
    return <HostPage />;
  }
  if (route.path === '/play') {
    return <PlayerPage roomCode={route.params.get('room') ?? ''} />;
  }
  if (route.path.startsWith('/r/')) {
    return <RedirectToPlay code={route.path.slice(3)} />;
  }
  return <HomePage />;
}

/** Прямой заход на `/r/CODE` (например, в dev-сервере) ведёт на вход игрока. */
function RedirectToPlay({ code }: { code: string }) {
  useEffect(() => {
    navigate(`/play?room=${encodeURIComponent(code)}`);
  }, [code]);
  return null;
}
