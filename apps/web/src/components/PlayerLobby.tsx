import type { ErrorPayload, RoomStatePayload } from '../api/protocol';
import type { AudioSnapshot } from '../lib/audio';
import {
  REMOTE_LOBBY_HINT,
  isRemotePlay,
  remoteAudioStatus,
  remoteReadyLabel,
} from '../lib/remote';
import { settingsSummary } from '../lib/settings';
import { ErrorBanner } from './Banners';
import { RemoteNotice } from './RemoteNotice';
import { SeatList } from './SeatList';

interface PlayerLobbyProps {
  state: RoomStatePayload;
  leaving: boolean;
  error: ErrorPayload | null;
  /** Состояние звука на устройстве игрока (`remote`, §4.6.5). */
  audio: AudioSnapshot | null;
  /** Жест игрока «Готов»: разрешает звук и запускает предзагрузку. */
  onReady: () => void;
  onLeave: () => void;
  onDismissError: () => void;
}

/** Экран игрока P-2: своё место, список мест и ожидание ведущего. */
export function PlayerLobby({
  state,
  leaving,
  error,
  audio,
  onReady,
  onLeave,
  onDismissError,
}: PlayerLobbyProps) {
  const seat = state.me?.seat ?? null;
  const online = state.players.filter((player) => player.connected).length;
  const total = state.players.length;
  const remote = isRemotePlay(state.settings.playMode);
  const soundReady = audio !== null && audio.unlocked && audio.ready;

  return (
    <div className="stack">
      <ErrorBanner error={error} onDismiss={onDismissError} />

      <section className="panel player-seat-panel" aria-labelledby="player-seat-title">
        <p className="eyebrow">Комната {state.code}</p>
        <h2 id="player-seat-title">
          {seat !== null ? `Вы — игрок №${seat}` : 'Вы в комнате'}
        </h2>
        <p className="muted">
          Игроков: {total} из 20 · на связи {online}
        </p>
        {remote && (
          <RemoteNotice hint={REMOTE_LOBBY_HINT} />
        )}
      </section>

      {remote && (
        <section className="panel" aria-labelledby="player-sound-title">
          <h2 id="player-sound-title">Звук</h2>
          <p className="hint" aria-live="polite">
            {audio !== null
              ? remoteAudioStatus(audio)
              : 'Звук выключен: нажмите «Готов», чтобы слышать фразы ведущего.'}
          </p>
          <button
            type="button"
            className={soundReady ? 'button button-quiet' : 'button button-primary'}
            onClick={onReady}
            disabled={soundReady || (audio !== null && audio.loading)}
          >
            {audio !== null ? remoteReadyLabel(audio) : 'Готов'}
          </button>
        </section>
      )}

      <section className="panel" aria-labelledby="player-seats-title">
        <h2 id="player-seats-title">Места</h2>
        <SeatList players={state.players} />
      </section>

      <section className="panel waiting-panel" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <div>
          <p className="waiting-title">Ждём ведущего</p>
          <p className="muted">Партия начнётся, когда ведущий нажмёт «Начать игру».</p>
        </div>
      </section>

      <p className="muted center">{settingsSummary(state.settings)}</p>

      <button type="button" className="button button-quiet" onClick={onLeave} disabled={leaving}>
        {leaving ? 'Выходим…' : 'Выйти из комнаты'}
      </button>
    </div>
  );
}
