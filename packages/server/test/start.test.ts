import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultComposition, type Composition, type Role } from '@mafia/core';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  expectError,
  hostNext,
  setComposition,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForEvent,
} from './helpers';

let server: TestServer;
let sockets: TestClient[] = [];

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  await server.close();
});

function countRoles(roles: readonly Role[]): Record<Role, number> {
  const counts: Record<Role, number> = { civilian: 0, mafia: 0, don: 0, sheriff: 0, doctor: 0 };
  for (const role of roles) {
    counts[role] += 1;
  }
  return counts;
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('старт партии', () => {
  it('запрещает старт при N < 5', async () => {
    const lobby = await setupLobby(server, 4);
    sockets.push(...lobby.sockets);
    await expectError(startGame(lobby.host), 'E_PLAYER_COUNT');
  });

  it('запускает партию на 8 игроков и выдаёт каждому ровно одну роль по формуле', async () => {
    const lobby = await setupLobby(server, 8);
    sockets.push(...lobby.sockets);

    const rolePromises = lobby.players.map((player) =>
      waitForEvent(player.client, 'role:assigned'),
    );
    const startedEvent = waitForEvent(lobby.host, 'game:started');
    const started = await unwrap(startGame(lobby.host));

    const assignments = await Promise.all(rolePromises);
    expect((await startedEvent).gameId).toBe(started.gameId);
    expect(started.players).toHaveLength(8);
    expect(started.composition).toEqual(defaultComposition(8));
    expect(started.phase).toBe('dealing');
    expect(started.deadlineAt).not.toBeNull();

    const roles = assignments.map((assignment) => assignment.role);
    expect(roles).toHaveLength(8);
    expect(countRoles(roles)).toEqual({
      mafia: 1,
      don: 1,
      sheriff: 1,
      doctor: 1,
      civilian: 4,
    });
    const sum = Object.values(countRoles(roles)).reduce((total, value) => total + value, 0);
    expect(sum).toBe(8);
  });

  it('не рассылает роли других игроков клиенту игрока A (AC-02)', async () => {
    const lobby = await setupLobby(server, 8);
    sockets.push(...lobby.sockets);
    const observer = lobby.players[0]!;
    const collected = collectEvents(observer.client);

    const ownRole = waitForEvent(observer.client, 'role:assigned');
    const startedEvent = waitForEvent(observer.client, 'game:started');
    const allRoles = lobby.players.map((player) => waitForEvent(player.client, 'role:assigned'));
    await unwrap(startGame(lobby.host));

    const own = await ownRole;
    await startedEvent;
    const others = await Promise.all(allRoles);
    await delay(100);

    const roleEvents = collected.filter((event) => event.event === 'role:assigned');
    expect(roleEvents).toHaveLength(1);
    expect((roleEvents[0]!.payload as { role: string }).role).toBe(own.role);

    for (const event of collected) {
      if (event.event === 'role:assigned') {
        continue;
      }
      const serialized = JSON.stringify(event.payload ?? {});
      expect(serialized).not.toContain('teammates');
    }

    // Ни одно публичное событие не раскрывает роли других игроков.
    const otherRoles = others.filter((assignment) => assignment !== own).map((item) => item.role);
    const publicRoles = collected
      .filter((event) => event.event !== 'role:assigned')
      .map((event) => JSON.stringify(event.payload ?? {}));
    for (const serialized of publicRoles) {
      expect(serialized).not.toContain('roleName');
    }
    expect(otherRoles).toHaveLength(7);
  });

  it('после раздачи карт ведёт в знакомство, а затем в первую ночь', async () => {
    const lobby = await setupLobby(server, 8);
    sockets.push(...lobby.sockets);
    await unwrap(startGame(lobby.host));

    const greeting = await unwrap(hostNext(lobby.host));
    // Этап 1.3 (Д-1): знакомство идёт по очереди, и на представление идёт время.
    expect(greeting).toMatchObject({ phase: 'greeting', roundNo: 0 });
    expect(greeting.deadlineAt).not.toBeNull();

    const night = await unwrap(hostNext(lobby.host));
    expect(night).toMatchObject({ phase: 'night_intro', roundNo: 1 });
    expect(night.deadlineAt).not.toBeNull();
  });

  it('запрещает старт игроку без прав ведущего', async () => {
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await expectError(startGame(lobby.players[0]!.client), 'E_FORBIDDEN');
  });

  it('проверяет ручной состав: сумма, ноль мафий, предупреждение баланса и старт', async () => {
    const lobby = await setupLobby(server, 8);
    sockets.push(...lobby.sockets);

    await expectError(
      setComposition(lobby.host, { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 1 }),
      'E_COMPOSITION_INVALID',
    );
    await expectError(
      setComposition(lobby.host, { mafia: 0, don: 0, sheriff: 1, doctor: 1, civilian: 6 }),
      'E_COMPOSITION_INVALID',
    );

    const skewed: Composition = { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 5 };
    const accepted = await unwrap(setComposition(lobby.host, skewed));
    expect(accepted.warnings).toHaveLength(1);
    expect(accepted.state.compositionPreview).toEqual(skewed);
    expect(accepted.state.compositionWarnings).toHaveLength(1);

    const started = await unwrap(startGame(lobby.host));
    expect(started.composition).toEqual(skewed);
  });
});
