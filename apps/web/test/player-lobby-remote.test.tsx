import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoomStatePayload, Settings } from '../src/api/protocol';
import type { AudioSnapshot } from '../src/lib/audio';
import { PlayerLobby } from '../src/components/PlayerLobby';

const localSettings: Settings = {
  playMode: 'local',
  votingMode: 'host',
  dayTimerSec: 0,
  revealEliminatedRole: false,
  highlightAction: true,
  vibration: false,
};

const remoteSettings: Settings = { ...localSettings, playMode: 'remote', votingMode: 'app' };

const audio: AudioSnapshot = {
  supported: true,
  unlocked: true,
  ready: false,
  loading: false,
  progress: 0,
  error: null,
  musicId: null,
  musicVolume: 0.55,
  voiceVolume: 1,
};

function state(settings: Settings): RoomStatePayload {
  return {
    code: 'ABC234',
    status: 'open',
    settings,
    compositionPreview: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
    compositionWarnings: [],
    players: [
      { id: 'p1', nick: 'Аня', seat: 1, connected: true },
      { id: 'p2', nick: 'Борис', seat: 2, connected: true },
    ],
    me: { id: 'p1', seat: 1, isHost: false },
    game: null,
  };
}

function renderLobby(settings: Settings, audioState: AudioSnapshot | null) {
  const onReady = vi.fn();
  render(
    <PlayerLobby
      state={state(settings)}
      leaving={false}
      error={null}
      audio={audioState}
      onReady={onReady}
      onLeave={() => undefined}
      onDismissError={() => undefined}
    />,
  );
  return { onReady };
}

describe('лобби игрока в удалённой игре', () => {
  it('без remote нет подсказки и кнопки «Готов»', () => {
    renderLobby(localSettings, audio);

    expect(screen.queryByRole('note', { name: 'Удалённая игра' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Готов' })).toBeNull();
  });

  it('в remote напоминает про наушники и стрим', () => {
    renderLobby(remoteSettings, audio);

    expect(screen.getByRole('note', { name: 'Удалённая игра' }).textContent).toMatch(
      /наушники/,
    );
    expect(screen.getByRole('button', { name: 'Готов' })).toBeTruthy();
  });

  it('«Готов» включает звук игрока жестом', () => {
    const { onReady } = renderLobby(remoteSettings, audio);

    fireEvent.click(screen.getByRole('button', { name: 'Готов' }));
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('во время предзагрузки кнопка занята, после — «Звук включён»', () => {
    renderLobby(remoteSettings, { ...audio, ready: false, loading: true, progress: 0.3 });

    const loading = screen.getByRole('button', { name: 'Загружаем звук…' }) as HTMLButtonElement;
    expect(loading.disabled).toBe(true);
    expect(screen.getByText('Загружаем звук: 30%')).toBeTruthy();
  });

  it('готовый звук больше не требует нажатия', () => {
    renderLobby(remoteSettings, { ...audio, ready: true });

    const ready = screen.getByRole('button', { name: 'Звук включён' }) as HTMLButtonElement;
    expect(ready.disabled).toBe(true);
    expect(screen.getByText(/Звук готов/)).toBeTruthy();
  });
});
