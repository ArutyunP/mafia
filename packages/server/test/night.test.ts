import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Composition, Phase } from '@mafia/core';
import type {
  CheckResultPayload,
  HostActionsStatePayload,
  NightResultPayload,
  PhaseChangedPayload,
  RoleAssignedPayload,
} from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  createClientSocket,
  expectError,
  hostNext,
  setComposition,
  setupLobby,
  startGame,
  startTestServer,
  submitNightAction,
  unwrap,
  waitForConnect,
  waitForEvent,
} from './helpers';

interface Lobby {
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
  sockets: TestClient[];
  cleanup: () => void;
}

interface NightSetup {
  lobby: Lobby;
  roles: RoleAssignedPayload[];
}

let server: TestServer | null = null;
let sockets: TestClient[] = [];
let extraDbPath: string | null = null;

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  if (server) {
    await server.close();
    server = null;
  }
  if (extraDbPath) {
    rmSync(extraDbPath, { force: true });
    rmSync(`${extraDbPath}-wal`, { force: true });
    rmSync(`${extraDbPath}-shm`, { force: true });
    extraDbPath = null;
  }
});

async function startGameWithRoles(
  options: {
    players: number;
    composition?: Composition;
    timing?: { mafiaShotMs?: number };
  },
): Promise<NightSetup> {
  server = await startTestServer({
    gameTiming: {
      nightIntroMs: 60_000,
      mafiaMeetMs: 60_000,
      mafiaShotMs: options.timing?.mafiaShotMs ?? 60_000,
      donCheckMs: 60_000,
      sheriffCheckMs: 60_000,
      doctorHealMs: 60_000,
      nightResolveMs: 60_000,
    },
  });
  const lobby = await setupLobby(server, options.players);
  sockets = [...lobby.sockets];
  if (options.composition) {
    await unwrap(setComposition(lobby.host, options.composition));
  }
  const assignments = lobby.players.map((player) =>
    waitForEvent(player.client, 'role:assigned'),
  );
  await unwrap(startGame(lobby.host));
  const roles = await Promise.all(assignments);
  return { lobby, roles };
}

function actorsByRole(
  setup: NightSetup,
  role: RoleAssignedPayload['role'],
): Array<{ client: TestClient; seat: number; index: number }> {
  const result: Array<{ client: TestClient; seat: number; index: number }> = [];
  setup.roles.forEach((assigned, index) => {
    if (assigned.role === role) {
      const player = setup.lobby.players[index];
      if (player) {
        result.push({ client: player.client, seat: player.seat, index });
      }
    }
  });
  return result;
}

function mafiaActors(
  setup: NightSetup,
): Array<{ client: TestClient; seat: number; index: number }> {
  return [
    ...actorsByRole(setup, 'mafia'),
    ...actorsByRole(setup, 'don'),
  ].sort((left, right) => left.index - right.index);
}

function civilianSeat(setup: NightSetup, skipSeats: number[] = []): number {
  const index = setup.roles.findIndex(
    (assigned, position) =>
      assigned.role === 'civilian' && !skipSeats.includes(setup.lobby.players[position]!.seat),
  );
  if (index < 0) {
    throw new Error('В составе нет подходящего мирного жителя');
  }
  return setup.lobby.players[index]!.seat;
}

async function advanceTo(host: TestClient, phase: Phase): Promise<PhaseChangedPayload> {
  for (let guard = 0; guard < 12; guard += 1) {
    const payload = await unwrap(hostNext(host));
    if (payload.phase === phase) {
      return payload;
    }
    if (payload.phase === 'finished') {
      break;
    }
  }
  throw new Error(`Не дошли до фазы ${phase}`);
}

/** Полный ночной цикл: мафия → [дон] → [шериф] → [доктор] → разрешение. */
async function closeActions(host: TestClient): Promise<PhaseChangedPayload> {
  return unwrap(hostNext(host));
}

describe('ночные действия (шаг 4)', () => {
  it('лечение отменяет выстрел мафии', async () => {
    const setup = await startGameWithRoles({ players: 8 });
    const mafia = mafiaActors(setup);
    const civilian = civilianSeat(setup);
    const doctor = actorsByRole(setup, 'doctor')[0]!;

    await advanceTo(setup.lobby.host, 'mafia_shot');
    const nightResultPromise = waitForEvent(setup.lobby.host, 'host:night_result');
    const morningPromise = waitForEvent(setup.lobby.host, 'morning:result');
    const hostEvents = collectEvents(setup.lobby.host);

    for (const actor of mafia) {
      await unwrap(submitNightAction(actor.client, civilian));
    }

    let phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('sheriff_check');
    const sheriff = actorsByRole(setup, 'sheriff')[0]!;
    await unwrap(submitNightAction(sheriff.client, civilian));

    phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('doctor_heal');
    await unwrap(submitNightAction(doctor.client, civilian));

    phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('night_resolve');

    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.shotSeat).toBe(civilian);
    expect(nightResult.healedSeat).toBe(civilian);
    expect(nightResult.healed).toBe(true);
    expect(nightResult.cancelled).toBe(true);
    expect(nightResult.killedSeat).toBeNull();

    await closeActions(setup.lobby.host);
    const morning = await morningPromise;
    expect(morning.killedSeat).toBeNull();
    expect(morning.healed).toBe(true);

    const eliminated = hostEvents.filter((event) => event.event === 'player:eliminated');
    expect(eliminated).toHaveLength(0);
  });

  it('при расколе мафии цель выбирает дон', async () => {
    const composition: Composition = {
      mafia: 3,
      don: 1,
      sheriff: 1,
      doctor: 1,
      civilian: 4,
    };
    const setup = await startGameWithRoles({ players: 9, composition });
    const don = actorsByRole(setup, 'don')[0]!;
    const mafia = actorsByRole(setup, 'mafia');
    expect(mafia).toHaveLength(2);
    const donTarget = civilianSeat(setup);
    const mafiaTarget = civilianSeat(setup, [donTarget]);

    await advanceTo(setup.lobby.host, 'mafia_shot');
    const nightResultPromise = waitForEvent(setup.lobby.host, 'host:night_result');

    await unwrap(submitNightAction(don.client, donTarget));
    for (const actor of mafia) {
      await unwrap(submitNightAction(actor.client, mafiaTarget));
    }

    let phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('don_check');
    const donCheck = waitForEvent(don.client, 'check:result');
    const checkTarget = civilianSeat(setup, [don.seat]);
    await unwrap(submitNightAction(don.client, checkTarget));
    const donAnswer: CheckResultPayload = await donCheck;
    expect(['sheriff', 'not_sheriff']).toContain(donAnswer.answer);

    phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('sheriff_check');
    const sheriff = actorsByRole(setup, 'sheriff')[0]!;
    await unwrap(
      submitNightAction(sheriff.client, civilianSeat(setup, [sheriff.seat])),
    );

    phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('doctor_heal');
    await closeActions(setup.lobby.host);

    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.donDecided).toBe(true);
    expect(nightResult.shotSeat).toBe(donTarget);
    expect(nightResult.killedSeat).toBe(donTarget);
  });

  it('без дона при равенстве голосов мафия промахивается', async () => {
    const setup = await startGameWithRoles({ players: 8 });
    const mafia = mafiaActors(setup);
    expect(mafia).toHaveLength(2);
    const firstTarget = civilianSeat(setup);
    const secondTarget = civilianSeat(setup, [firstTarget]);

    await advanceTo(setup.lobby.host, 'mafia_shot');
    const nightResultPromise = waitForEvent(setup.lobby.host, 'host:night_result');

    await unwrap(submitNightAction(mafia[0]!.client, firstTarget));
    await unwrap(submitNightAction(mafia[1]!.client, secondTarget));

    let phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('sheriff_check');
    const sheriff = actorsByRole(setup, 'sheriff')[0]!;
    await unwrap(submitNightAction(sheriff.client, civilianSeat(setup, [sheriff.seat])));

    phase = await closeActions(setup.lobby.host);
    expect(phase.phase).toBe('doctor_heal');
    const doctor = actorsByRole(setup, 'doctor')[0]!;
    await unwrap(submitNightAction(doctor.client, firstTarget));

    await closeActions(setup.lobby.host);
    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.tie).toBe(true);
    expect(nightResult.missed).toBe(true);
    expect(nightResult.killedSeat).toBeNull();
  });

  it('шериф получает ответ только себе и не может проверить себя', async () => {
    const setup = await startGameWithRoles({ players: 8 });
    const sheriff = actorsByRole(setup, 'sheriff')[0]!;
    const other = setup.lobby.players.find((player) => player.seat !== sheriff.seat)!;
    const targetIndex = setup.roles.findIndex(
      (assigned) => assigned.role === 'mafia' || assigned.role === 'don',
    );
    const targetSeat = setup.lobby.players[targetIndex]!.seat;

    await advanceTo(setup.lobby.host, 'mafia_shot');
    const mafia = mafiaActors(setup);
    for (const actor of mafia) {
      await unwrap(submitNightAction(actor.client, civilianSeat(setup)));
    }

    const optionsPromise = waitForEvent(
      sheriff.client,
      'action:options',
      (payload) => payload.phase === 'sheriff_check',
    );
    await closeActions(setup.lobby.host); // mafia_shot → sheriff_check
    const options = await optionsPromise;
    expect(options.seats).not.toContain(sheriff.seat);

    const otherEvents = collectEvents(other.client);
    const checkPromise = waitForEvent(sheriff.client, 'check:result');
    const result = await unwrap(submitNightAction(sheriff.client, targetSeat));
    expect(result.targetSeat).toBe(targetSeat);
    const check = await checkPromise;
    expect(check.targetSeat).toBe(targetSeat);
    expect(check.answer).toBe('mafia');

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(otherEvents.filter((event) => event.event === 'check:result')).toHaveLength(0);

    await expect(
      expectError(submitNightAction(sheriff.client, sheriff.seat), 'E_TARGET_INVALID'),
    ).resolves.toBeDefined();
  });

  it('повторная отправка заменяет прошлый выбор мафии', async () => {
    const setup = await startGameWithRoles({ players: 5 });
    const mafia = mafiaActors(setup)[0]!;
    const firstTarget = civilianSeat(setup);
    const secondTarget = civilianSeat(setup, [firstTarget]);

    await advanceTo(setup.lobby.host, 'mafia_shot');
    const actionsPromise = waitForEvent(
      setup.lobby.host,
      'host:actions_state',
      (payload: HostActionsStatePayload) =>
        payload.phase === 'mafia_shot' &&
        payload.expected.some((entry) => entry.done && entry.targetSeat === secondTarget),
    );
    await unwrap(submitNightAction(mafia.client, firstTarget));
    await unwrap(submitNightAction(mafia.client, secondTarget));
    const actions = await actionsPromise;
    expect(actions.expected[0]?.targetSeat).toBe(secondTarget);

    await closeActions(setup.lobby.host); // → doctor_heal
    const nightResultPromise = waitForEvent(setup.lobby.host, 'host:night_result');
    await closeActions(setup.lobby.host); // → night_resolve
    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.shotSeat).toBe(secondTarget);
  });

  it('действие после закрытия подфазы отклоняется', async () => {
    const setup = await startGameWithRoles({ players: 5 });
    const mafia = mafiaActors(setup)[0]!;
    const phase = await advanceTo(setup.lobby.host, 'mafia_shot');
    await closeActions(setup.lobby.host);

    const error = await expectError(
      submitNightAction(mafia.client, civilianSeat(setup), phase.phaseId),
      'E_PHASE_CLOSED',
    );
    expect(error.message).toContain('Подфаза уже сменилась');
  });

  it('по таймауту подфаза закрывается без выстрела', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      timing: { mafiaShotMs: 100 },
    });
    await advanceTo(setup.lobby.host, 'mafia_shot');
    const nextPhase = await waitForEvent(
      setup.lobby.host,
      'phase:changed',
      (payload) => payload.phase === 'doctor_heal',
      4000,
    );
    expect(nextPhase.phase).toBe('doctor_heal');

    const nightResultPromise = waitForEvent(setup.lobby.host, 'host:night_result');
    await closeActions(setup.lobby.host); // doctor_heal без выбора → night_resolve
    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.missed).toBe(true);
    expect(nightResult.killedSeat).toBeNull();
  });

  it('ход ночи не утекает в общий поток', async () => {
    const setup = await startGameWithRoles({ players: 9 });
    const civilianIndex = setup.roles.findIndex((assigned) => assigned.role === 'civilian');
    const civilian = setup.lobby.players[civilianIndex]!;
    const events = collectEvents(civilian.client);

    await advanceTo(setup.lobby.host, 'mafia_shot');
    for (const actor of mafiaActors(setup)) {
      await unwrap(submitNightAction(actor.client, civilianSeat(setup)));
    }
    await closeActions(setup.lobby.host);
    const don = actorsByRole(setup, 'don')[0]!;
    await unwrap(submitNightAction(don.client, civilianSeat(setup, [don.seat])));
    await closeActions(setup.lobby.host);
    const sheriff = actorsByRole(setup, 'sheriff')[0]!;
    await unwrap(submitNightAction(sheriff.client, civilianSeat(setup, [sheriff.seat])));
    await closeActions(setup.lobby.host);
    await closeActions(setup.lobby.host);
    await closeActions(setup.lobby.host);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const forbidden = new Set([
      'action:options',
      'action:accepted',
      'check:result',
      'host:actions_state',
      'host:night_result',
      'mafia:team',
    ]);
    for (const event of events) {
      expect(forbidden.has(event.event)).toBe(false);
    }
  });

  it('восстанавливает подфазу и выбор после рестарта сервера', async () => {
    extraDbPath = join(tmpdir(), `mafia-night-restart-${Date.now()}.db`);
    const first = await startTestServer({
      dbPath: extraDbPath,
      gameTiming: {
        nightIntroMs: 60_000,
        mafiaMeetMs: 60_000,
        mafiaShotMs: 60_000,
        donCheckMs: 60_000,
        sheriffCheckMs: 60_000,
        doctorHealMs: 60_000,
        nightResolveMs: 60_000,
      },
    });
    const lobby = await setupLobby(first, 5);
    sockets = [...lobby.sockets];
    const assignments = lobby.players.map((player) =>
      waitForEvent(player.client, 'role:assigned'),
    );
    await unwrap(startGame(lobby.host));
    const roles = await Promise.all(assignments);
    const setup: NightSetup = { lobby, roles };
    const mafia = mafiaActors(setup)[0]!;
    const targetSeat = civilianSeat(setup);

    await advanceTo(lobby.host, 'mafia_shot');
    await unwrap(submitNightAction(mafia.client, targetSeat));

    closeClients(sockets);
    sockets = [];
    await first.close({ keepDatabase: true });

    server = await startTestServer({
      dbPath: extraDbPath,
      gameTiming: {
        nightIntroMs: 60_000,
        mafiaMeetMs: 60_000,
        mafiaShotMs: 60_000,
        donCheckMs: 60_000,
        sheriffCheckMs: 60_000,
        doctorHealMs: 60_000,
        nightResolveMs: 60_000,
      },
    });
    const host = createClientSocket(server.url, lobby.hostToken);
    sockets = [host];

    const resumedPromise = waitForEvent(
      host,
      'host:actions_state',
      (payload: HostActionsStatePayload) =>
        payload.phase === 'mafia_shot' && payload.expected.some((entry) => entry.done),
      5000,
    );
    await waitForConnect(host);
    const resumed = await resumedPromise;
    expect(resumed.expected[0]?.targetSeat).toBe(targetSeat);

    const nightResultPromise = waitForEvent(host, 'host:night_result');
    await closeActions(host); // mafia_shot → doctor_heal
    await closeActions(host); // doctor_heal → night_resolve
    const nightResult: NightResultPayload = await nightResultPromise;
    expect(nightResult.shotSeat).toBe(targetSeat);
    expect(nightResult.killedSeat).toBe(targetSeat);
  });
});
