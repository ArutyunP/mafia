import { useState } from 'react';
import type { ErrorPayload } from '../api/protocol';
import { PlayerEntry } from '../components/PlayerEntry';
import { saveLastNick, savePlayerToken, loadLastNick } from '../lib/storage';
import { navigate } from '../lib/router';
import { LobbySocket } from '../lib/socket';

const OFFLINE: ErrorPayload = {
  code: 'E_SERVER',
  message: 'Нет соединения с сервером. Проверьте сеть и попробуйте ещё раз.',
};

/** Экран H-1 + развилка: создать игру или войти по коду. */
export function HomePage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorPayload | null>(null);

  const join = async (code: string, nick: string): Promise<void> => {
    setBusy(true);
    setError(null);
    const socket = new LobbySocket({ autoConnect: false });
    try {
      const connected = await socket.ensureConnected();
      if (!connected) {
        setError(OFFLINE);
        return;
      }
      const result = await socket.joinRoom(code, nick);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      savePlayerToken(code, result.data.playerToken);
      saveLastNick(nick);
      navigate(`/play?room=${encodeURIComponent(code)}`);
    } finally {
      socket.dispose();
      setBusy(false);
    }
  };

  return (
    <div className="stack home">
      <section className="panel hero-panel" aria-labelledby="home-title">
        <p className="eyebrow">Игра на телефонах</p>
        <h1 id="home-title">Мафия</h1>
        <p className="muted">
          Ведущий создаёт комнату и раздаёт роли, игроки входят по коду или ссылке.
          Без регистрации и бумажных карт.
        </p>
        <button
          type="button"
          className="button button-primary button-large"
          onClick={() => navigate('/host')}
        >
          Создать игру
        </button>
        <p className="hint">Вы ведущий: карты, ночь и голосование будут на следующих шагах.</p>
      </section>

      <PlayerEntry
        initialNick={loadLastNick()}
        busy={busy}
        error={error}
        onSubmit={(code, nick) => void join(code, nick)}
        onDismissError={() => setError(null)}
      />
    </div>
  );
}
