import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  connectClient,
  createClientSocket,
  createRoom,
  expectError,
  joinRoom,
  kickPlayer,
  leaveRoom,
  reorderPlayers,
  resumeHost,
  resumePlayer,
  roomState,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForConnect,
  waitForDisconnect,
  waitForEvent,
} from './helpers';

let server: TestServer;
let sockets: TestClient[] = [];

async function newClient(token?: string): Promise<TestClient> {
  const client = await connectClient(server.url, token);
  sockets.push(client);
  return client;
}

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  await server.close();
});

describe('комнаты и лобби', () => {
  it('создаёт комнату, впускает двух игроков и отдаёт обоим одинаковый состав мест', async () => {
    const host = await newClient();
    const createdEvent = waitForEvent(host, 'room:created');
    const created = await unwrap(createRoom(host));
    const event = await createdEvent;

    expect(created.code).toHaveLength(6);
    expect(created.code).not.toMatch(/[0O1IL]/);
    expect(event.hostToken).toBe(created.hostToken);
    expect(created.joinUrl).toBe(`/r/${created.code}`);

    const first = await newClient();
    const second = await newClient();
    const joinedFirst = await unwrap(joinRoom(first, created.code, ' Анна '));
    const joinedSecond = await unwrap(joinRoom(second, created.code.toLowerCase(), 'Борис'));

    expect(joinedFirst.playerToken).not.toBe(joinedSecond.playerToken);
    expect(joinedFirst.playerToken.length).toBeGreaterThan(20);

    const firstState = await unwrap(roomState(first));
    const secondState = await unwrap(roomState(second));
    for (const state of [firstState, secondState]) {
      expect(state.code).toBe(created.code);
      expect(state.players.map((player) => player.seat)).toEqual([1, 2]);
      expect(state.players.map((player) => player.nick)).toEqual(['Анна', 'Борис']);
    }
    expect(firstState.me).toMatchObject({ seat: 1, isHost: false });
    expect(secondState.me).toMatchObject({ seat: 2, isHost: false });

    const hostState = await unwrap(roomState(host));
    expect(hostState.me).toMatchObject({ isHost: true, seat: null });
    expect(hostState.players).toHaveLength(2);

    const roomRow = server.handle.db
      .prepare('SELECT host_token_hash FROM room WHERE code = ?')
      .get(created.code) as { host_token_hash: string };
    expect(roomRow.host_token_hash).toHaveLength(64);
    expect(roomRow.host_token_hash).not.toBe(created.hostToken);

    const playerRow = server.handle.db
      .prepare('SELECT token_hash FROM player WHERE nick = ?')
      .get('Анна') as { token_hash: string };
    expect(playerRow.token_hash).toHaveLength(64);
    expect(playerRow.token_hash).not.toBe(joinedFirst.playerToken);
  });

  it('отклоняет неверный код с E_BAD_CODE', async () => {
    const player = await newClient();
    const errorEvent = waitForEvent(player, 'error');
    const error = await expectError(joinRoom(player, 'ZZZZZZ', 'Ник'), 'E_BAD_CODE');
    expect(error.code).toBe('E_BAD_CODE');
    expect((await errorEvent).code).toBe('E_BAD_CODE');
  });

  it('не пускает 21-го игрока: E_ROOM_FULL', async () => {
    const host = await newClient();
    const created = await unwrap(createRoom(host));

    for (let index = 1; index <= 20; index += 1) {
      const player = await newClient();
      await unwrap(joinRoom(player, created.code, `Игрок ${index}`));
    }

    const extra = await newClient();
    await expectError(joinRoom(extra, created.code, 'Двадцать первый'), 'E_ROOM_FULL');

    const hostState = await unwrap(roomState(host));
    expect(hostState.players).toHaveLength(20);
  });

  it('удаляет кикнутого игрока из лобби и не включает его в старт', async () => {
    const lobby = await setupLobby(server, 6);
    sockets.push(...lobby.sockets);
    const victim = lobby.players[2]!;
    const kickedDisconnect = waitForDisconnect(victim.client);

    const state = await unwrap(kickPlayer(lobby.host, victim.playerId));

    expect(state.players).toHaveLength(5);
    expect(state.players.map((player) => player.seat)).toEqual([1, 2, 3, 4, 5]);
    expect(state.players.some((player) => player.id === victim.playerId)).toBe(false);
    await kickedDisconnect;

    const started = await unwrap(startGame(lobby.host));
    expect(started.players).toHaveLength(5);
    expect(started.players.some((player) => player.id === victim.playerId)).toBe(false);
  });

  it('после кика до четырёх игроков старт запрещён', async () => {
    const lobby = await setupLobby(server, 6);
    sockets.push(...lobby.sockets);

    await unwrap(kickPlayer(lobby.host, lobby.players[0]!.playerId));
    await unwrap(kickPlayer(lobby.host, lobby.players[1]!.playerId));

    await expectError(startGame(lobby.host), 'E_PLAYER_COUNT');
  });

  it('host:reorder меняет номера мест 1..N и порядок попадает в старт', async () => {
    const lobby = await setupLobby(server, 6);
    sockets.push(...lobby.sockets);
    const reversed = [...lobby.players].reverse().map((player) => player.playerId);

    const state = await unwrap(reorderPlayers(lobby.host, reversed));
    expect(state.players.map((player) => player.id)).toEqual(reversed);
    expect(state.players.map((player) => player.seat)).toEqual([1, 2, 3, 4, 5, 6]);

    const startedEvent = waitForEvent(lobby.host, 'game:started');
    const started = await unwrap(startGame(lobby.host));
    expect(started.players.map((player) => player.id)).toEqual(reversed);
    expect((await startedEvent).players.map((player) => player.seat)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('возвращает то же место и ник после реконнекта по токену', async () => {
    const lobby = await setupLobby(server, 3);
    sockets.push(...lobby.sockets);
    const player = lobby.players[1]!;
    player.client.close();

    const restored = createClientSocket(server.url, player.token);
    sockets.push(restored);
    const restoredState = waitForEvent(restored, 'room:state');
    await waitForConnect(restored);

    const state = await restoredState;
    expect(state.me).toMatchObject({ isHost: false, seat: 2 });
    expect(state.players[1]).toMatchObject({ nick: 'Игрок 2', seat: 2 });

    const resumed = await unwrap(resumePlayer(restored));
    expect(resumed.state.me).toMatchObject({ seat: 2 });
    expect(resumed.role).toBeNull();
    expect(resumed.game).toBeNull();
  });

  it('возвращает комнату ведущему после реконнекта по hostToken', async () => {
    const host = await newClient();
    const created = await unwrap(createRoom(host));
    const player = await newClient();
    await unwrap(joinRoom(player, created.code, 'Гость'));
    host.close();

    const restored = createClientSocket(server.url, created.hostToken);
    sockets.push(restored);
    const restoredState = waitForEvent(restored, 'room:state');
    await waitForConnect(restored);

    const state = await restoredState;
    expect(state.code).toBe(created.code);
    expect(state.me).toMatchObject({ isHost: true });
    expect(state.players).toHaveLength(1);
  });

  it('room:leave освобождает место и перенумеровывает оставшихся', async () => {
    const lobby = await setupLobby(server, 3);
    sockets.push(...lobby.sockets);
    await unwrap(leaveRoom(lobby.players[0]!.client));

    const state = await unwrap(roomState(lobby.host));
    expect(state.players.map((player) => player.nick)).toEqual(['Игрок 2', 'Игрок 3']);
    expect(state.players.map((player) => player.seat)).toEqual([1, 2]);
  });
});

describe('ссылка на комнату для QR-кода', () => {
  it('с LAN-адресом отдаёт абсолютный URL с этим адресом и портом, а не localhost', async () => {
    const lanServer = await startTestServer({ lanAddress: '192.168.0.114' });
    const host = await connectClient(lanServer.url);
    try {
      const created = await unwrap(createRoom(host));
      expect(created.joinUrl).toBe(`http://192.168.0.114:${lanServer.port}/r/${created.code}`);

      const resumedHost = await connectClient(lanServer.url, created.hostToken);
      const resumed = await unwrap(resumeHost(resumedHost));
      expect(resumed.joinUrl).toBe(`http://192.168.0.114:${lanServer.port}/r/${created.code}`);
      resumedHost.disconnect();
    } finally {
      host.disconnect();
      await lanServer.close();
    }
  });

  it('BASE_URL важнее LAN-адреса', async () => {
    const lanServer = await startTestServer({
      lanAddress: '192.168.0.114',
      baseUrl: 'https://mafia.example',
    });
    const host = await connectClient(lanServer.url);
    try {
      const created = await unwrap(createRoom(host));
      expect(created.joinUrl).toBe(`https://mafia.example/r/${created.code}`);
    } finally {
      host.disconnect();
      await lanServer.close();
    }
  });
});