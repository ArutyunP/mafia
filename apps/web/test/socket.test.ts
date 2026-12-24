import { describe, expect, it, vi } from 'vitest';
import type { ConnectionStatus } from '../src/lib/socket';
import { LobbySocket } from '../src/lib/socket';
import { FakeRawSocket } from './helpers/fake-socket';

function createClient(): { client: LobbySocket; raw: FakeRawSocket } {
  const raw = new FakeRawSocket();
  const client = new LobbySocket({
    factory: () => raw,
    autoConnect: false,
  });
  return { client, raw };
}

describe('обёртка сокета', () => {
  it('подписывает и отписывает от события', () => {
    const { client, raw } = createClient();
    const received: string[] = [];
    const unsubscribe = client.on('room:state', (payload) => received.push(payload.code));

    raw.triggerEvent('room:state', { ...baseState(), code: 'FIRST' });
    expect(received).toEqual(['FIRST']);

    unsubscribe();
    raw.triggerEvent('room:state', { ...baseState(), code: 'SECOND' });
    expect(received).toEqual(['FIRST']);
  });

  it('пробрасывает серверную ошибку подписчику', () => {
    const { client, raw } = createClient();
    const errors: string[] = [];
    client.onError((error) => errors.push(error.code));

    raw.triggerServerError({ code: 'E_FORBIDDEN', message: 'нет доступа' });
    expect(errors).toEqual(['E_FORBIDDEN']);
  });

  it('сообщает статус подключения и отключения', () => {
    const { client, raw } = createClient();
    const statuses: ConnectionStatus[] = [];
    client.onStatus((status) => statuses.push(status));

    client.connect();
    raw.triggerConnect();
    raw.triggerDisconnect();

    expect(statuses).toEqual(['disconnected', 'connecting', 'connected', 'disconnected']);
  });

  it('после реконнекта сохраняет токен в handshake', () => {
    const { client, raw } = createClient();
    client.setToken('host-token');
    expect(raw.token).toBe('host-token');

    client.connect();
    raw.triggerConnect();
    raw.triggerDisconnect();
    raw.triggerConnect();

    expect(raw.token).toBe('host-token');
    expect(client.connected).toBe(true);
  });

  it('снимает токен при выходе', () => {
    const { client, raw } = createClient();
    client.setToken('token');
    client.setToken(null);
    expect(raw.token).toBeNull();
  });

  it('возвращает данные успешной команды', async () => {
    const { client, raw } = createClient();
    raw.triggerConnect();
    const result = await client.hostCreate();
    expect(result).toEqual(raw.createResult);
    expect(raw.createCalls).toBe(1);
  });

  it('пробрасывает ошибку команды без исключения', async () => {
    const { client, raw } = createClient();
    raw.triggerConnect();
    raw.joinResult = { ok: false, error: { code: 'E_BAD_CODE', message: 'нет комнаты' } };
    const result = await client.joinRoom('ABC234', 'Аня');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('E_BAD_CODE');
    }
  });

  it('не отправляет команду без соединения', async () => {
    const { client, raw } = createClient();
    const result = await client.hostCreate();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('E_SERVER');
    }
    expect(raw.createCalls).toBe(0);
  });

  it('завершает запрос по таймауту', async () => {
    vi.useFakeTimers();
    try {
      const { client, raw } = createClient();
      raw.triggerConnect();
      raw.respondToCommands = false;
      const pending = client.hostCreate();
      await vi.advanceTimersByTimeAsync(12_100);
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toContain('не ответил');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('передаёт код и ник при входе', async () => {
    const { client, raw } = createClient();
    raw.triggerConnect();
    await client.joinRoom('ABC234', 'Аня');
    expect(raw.joinCalls).toEqual([{ code: 'ABC234', nick: 'Аня' }]);
  });

  it('подтверждает итоги партии для новой игры в той же комнате', async () => {
    const { client, raw } = createClient();
    raw.triggerConnect();
    const result = await client.hostNewGame();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.game).toBeNull();
    }
    expect(raw.newGameCalls).toBe(1);
  });

  it('передаёт ночной выбор с номером подфазы', async () => {
    const { client, raw } = createClient();
    raw.triggerConnect();
    const result = await client.actionSubmit(3, 'game:1:mafia_shot');
    expect(result.ok).toBe(true);
    expect(raw.actionCalls).toEqual([
      { targetSeat: 3, phaseId: 'game:1:mafia_shot' },
    ]);
  });
});

function baseState() {
  return {
    code: 'ABC234',
    status: 'open' as const,
    settings: {
      playMode: 'local' as const,
      votingMode: 'host' as const,
      dayTimerSec: 0,
      revealEliminatedRole: false,
      highlightAction: true,
      vibration: false,
    },
    compositionPreview: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
    compositionWarnings: [],
    players: [],
    me: null,
    game: null,
  };
}
