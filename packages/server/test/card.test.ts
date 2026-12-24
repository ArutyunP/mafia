import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RoleAssignedPayload } from '../src';
import type { CollectedEvent, TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  denyRepeat,
  expectError,
  grantRepeat,
  hostNext,
  requestRepeat,
  resumePlayer,
  revealCard,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForEvent,
} from './helpers';

let server: TestServer;
let sockets: TestClient[] = [];
let lobby: Awaited<ReturnType<typeof setupLobby>>;
let roles: RoleAssignedPayload[];
let startEvents: CollectedEvent[][];

function isMafia(role: RoleAssignedPayload): boolean {
  return role.role === 'mafia' || role.role === 'don';
}

function mafiaIndexes(): number[] {
  const result: number[] = [];
  roles.forEach((role, index) => {
    if (isMafia(role)) {
      result.push(index);
    }
  });
  return result;
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

beforeEach(async () => {
  server = await startTestServer({
    gameTiming: { nightIntroMs: 60_000, mafiaMeetMs: 60_000, cardRequestCooldownMs: 0 },
  });
  lobby = await setupLobby(server, 8);
  sockets = [...lobby.sockets];

  startEvents = lobby.players.map((player) => collectEvents(player.client));
  const assignmentPromises = lobby.players.map((player) =>
    waitForEvent(player.client, 'role:assigned'),
  );
  await unwrap(startGame(lobby.host));
  roles = await Promise.all(assignmentPromises);
  await delay(50);
});

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  await server.close();
});

describe('карта роли и просмотры (шаг 3)', () => {
  it('первый показ записывается как first и появляется в счётчике ведущего', async () => {
    const player = lobby.players[0]!;
    const viewsPromise = waitForEvent(
      lobby.host,
      'host:card_views',
      (payload) =>
        payload.views.some((entry) => entry.playerId === player.playerId && entry.views === 1),
    );

    const result = await unwrap(revealCard(player.client, 'first', 800));

    expect(result).toEqual({ mode: 'first', views: 1, limit: 3 });
    const views = await viewsPromise;
    expect(views.views.find((entry) => entry.playerId === player.playerId)?.lastMode).toBe('first');
  });

  it('отклоняет повтор без разрешения ведущего', async () => {
    const player = lobby.players[1]!;
    await unwrap(revealCard(player.client, 'first', 800));

    const error = await expectError(revealCard(player.client, 'repeat', 800), 'E_FORBIDDEN');
    expect(error.message).toContain('Повторный просмотр не разрешён');
  });

  it('разрешение ведущего уходит только запросившему игроку', async () => {
    const player = lobby.players[2]!;
    const other = lobby.players[3]!;
    await unwrap(revealCard(player.client, 'first', 800));

    const requestPromise = waitForEvent(
      lobby.host,
      'card:request',
      (payload) => payload.playerId === player.playerId,
    );
    const repeatPromise = waitForEvent(player.client, 'role:repeat');
    const otherEvents = collectEvents(other.client);

    await unwrap(requestRepeat(player.client));
    const request = await requestPromise;
    expect(request.nick).toBe(`Игрок ${player.seat}`);
    expect(request.views).toBe(1);

    await unwrap(grantRepeat(lobby.host, player.playerId));
    const repeat = await repeatPromise;
    expect(repeat.role).toBe(roles[lobby.players.indexOf(player)]!.role);
    expect(repeat.grantedBy).toBe('host');

    await delay(50);
    expect(otherEvents.filter((event) => event.event === 'role:repeat')).toHaveLength(0);
    const second = await unwrap(revealCard(player.client, 'repeat', 800));
    expect(second.views).toBe(2);
  });

  it('после трёх показов выдаёт E_CARD_LIMIT_REACHED', async () => {
    const player = lobby.players[4]!;
    await unwrap(revealCard(player.client, 'first', 800));

    for (let view = 2; view <= 3; view += 1) {
      await unwrap(requestRepeat(player.client));
      await unwrap(grantRepeat(lobby.host, player.playerId));
      const revealed = await unwrap(revealCard(player.client, 'repeat', 800));
      expect(revealed.views).toBe(view);
    }

    await expectError(revealCard(player.client, 'repeat', 800), 'E_CARD_LIMIT_REACHED');
    await expectError(requestRepeat(player.client), 'E_CARD_LIMIT_REACHED');
  });

  it('запрос повтора виден только ведущему', async () => {
    const player = lobby.players[5]!;
    const other = lobby.players[6]!;
    await unwrap(revealCard(player.client, 'first', 800));

    const playerEvents = collectEvents(player.client);
    const otherEvents = collectEvents(other.client);
    const hostRequest = waitForEvent(
      lobby.host,
      'card:request',
      (payload) => payload.playerId === player.playerId,
    );

    await unwrap(requestRepeat(player.client));
    await hostRequest;
    await delay(50);

    expect(playerEvents.filter((event) => event.event === 'card:request')).toHaveLength(0);
    expect(otherEvents.filter((event) => event.event === 'card:request')).toHaveLength(0);
  });

  it('повторный запрос отклоняется по кулдауну', async () => {
    const cooled = await startTestServer({
      gameTiming: { nightIntroMs: 60_000, mafiaMeetMs: 60_000, cardRequestCooldownMs: 10_000 },
    });
    const cooledLobby = await setupLobby(cooled, 8);
    try {
      await unwrap(startGame(cooledLobby.host));
      const player = cooledLobby.players[0]!;
      await unwrap(revealCard(player.client, 'first', 800));
      await unwrap(requestRepeat(player.client));
      await unwrap(denyRepeat(cooledLobby.host, player.playerId));
      await expectError(requestRepeat(player.client), 'E_RATE_LIMIT');
    } finally {
      closeClients(cooledLobby.sockets);
      await cooled.close();
    }
  });

  it('после перезагрузки первый показ считается повтором и требует разрешения', async () => {
    const player = lobby.players[7]!;
    await unwrap(revealCard(player.client, 'first', 800));

    player.client.close();
    const again = await connectClient(server.url, player.token);
    sockets.push(again);

    const resumed = await unwrap(resumePlayer(again));
    expect(resumed.card?.views).toBe(1);
    expect(resumed.card?.canRequest).toBe(true);

    await expectError(revealCard(again, 'repeat', 800), 'E_FORBIDDEN');
  });
});

describe('приватность ролей и «свои» (шаг 3)', () => {
  it('в room:state нет ролей, а role:assigned приходит только владельцу', () => {
    startEvents.forEach((events, index) => {
      const assigned = events.filter((event) => event.event === 'role:assigned');
      expect(assigned).toHaveLength(1);
      expect((assigned[0]!.payload as RoleAssignedPayload).role).toBe(roles[index]!.role);

      const states = events.filter((event) => event.event === 'room:state');
      for (const state of states) {
        expect(state.payload).not.toHaveProperty('role');
        expect(state.payload).not.toHaveProperty('teammates');
      }
    });
  });

  it('teammates получает только мафия и только в раздаче', () => {
    roles.forEach((role) => {
      if (isMafia(role)) {
        expect(role.teammates?.length).toBeGreaterThanOrEqual(2);
      } else {
        expect(role.teammates).toBeUndefined();
      }
    });
  });

  it('«свои» приходят мафии только в фазе знакомства, остальные их не видят', async () => {
    const mafiaIdx = mafiaIndexes();
    expect(mafiaIdx.length).toBeGreaterThanOrEqual(2);
    const mafia = lobby.players[mafiaIdx[0]!]!;
    const mafiaMate = lobby.players[mafiaIdx[1]!]!;
    const civilianIdx = roles.findIndex((role) => !isMafia(role));
    const civilian = lobby.players[civilianIdx]!;

    const civilianEvents = collectEvents(civilian.client);
    const mafiaTeamPromise = waitForEvent(
      mafia.client,
      'mafia:team',
      (payload) => payload.teammates.length >= 2,
    );

    await unwrap(hostNext(lobby.host)); // dealing -> night_intro
    await delay(50);
    expect(civilianEvents.filter((event) => event.event === 'mafia:team')).toHaveLength(0);

    await unwrap(hostNext(lobby.host)); // night_intro -> mafia_meet
    const team = await mafiaTeamPromise;
    const seats = team.teammates.map((mate) => mate.seat).sort((a, b) => a - b);
    expect(seats).toContain(mafia.seat);
    expect(seats).toContain(mafiaMate.seat);
    expect(team.teammates.some((mate) => mate.isDon) || team.teammates.length === 2).toBe(true);

    await delay(50);
    expect(civilianEvents.filter((event) => event.event === 'mafia:team')).toHaveLength(0);
  });
});
