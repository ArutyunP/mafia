import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  createClientSocket,
  resumePlayer,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForConnect,
  waitForEvent,
} from './helpers';

const servers: TestServer[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  closeClients(clients);
  clients.length = 0;
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

describe('восстановление после рестарта (AC-14)', () => {
  it('поднимает комнату и активную партию из БД по токенам', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mafia-restart-'));
    const dbPath = join(directory, 'mafia.db');

    const first = await startTestServer({ dbPath });
    const lobby = await setupLobby(first, 8);
    const started = await unwrap(startGame(lobby.host));
    const player = lobby.players[2]!;
    closeClients(lobby.sockets);
    await first.close();

    const second = await startTestServer({ dbPath });
    servers.push(second);
    try {
      const restoredHost = createClientSocket(second.url, lobby.hostToken);
      clients.push(restoredHost);
      const hostStatePromise = waitForEvent(restoredHost, 'room:state');
      await waitForConnect(restoredHost);
      const hostState = await hostStatePromise;

      expect(hostState.code).toBe(lobby.code);
      expect(hostState.me).toMatchObject({ isHost: true });
      expect(hostState.players).toHaveLength(8);
      expect(hostState.game).toMatchObject({ gameId: started.gameId, phase: 'dealing' });

      const restoredPlayer = createClientSocket(second.url, player.token);
      clients.push(restoredPlayer);
      const playerStatePromise = waitForEvent(restoredPlayer, 'room:state');
      const rolePromise = waitForEvent(restoredPlayer, 'role:assigned');
      await waitForConnect(restoredPlayer);

      const playerState = await playerStatePromise;
      expect(playerState.me).toMatchObject({ seat: 3, isHost: false });
      expect(playerState.players[2]).toMatchObject({ nick: 'Игрок 3', seat: 3 });
      expect(playerState.game).toMatchObject({ gameId: started.gameId, phase: 'dealing' });

      const role = await rolePromise;
      expect(role.roleName.length).toBeGreaterThan(0);

      const resumed = await unwrap(resumePlayer(restoredPlayer));
      expect(resumed.role).not.toBeNull();
      expect(resumed.game).toMatchObject({ gameId: started.gameId, phase: 'dealing' });
    } finally {
      closeClients(clients);
      clients.length = 0;
      await second.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
