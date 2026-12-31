import { afterEach, describe, expect, it } from 'vitest';
import type { Phase } from '@mafia/core';
import type {
  AckResult,
  HostActionsStatePayload,
  PhaseChangedPayload,
  RoomStatePayload,
} from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  createRoom,
  expectError,
  hostNext,
  setSettings,
  startGame,
  startTestServer,
  unwrap,
} from './helpers';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: TestServer | null = null;
let sockets: TestClient[] = [];

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  if (server) {
    await server.close();
    server = null;
  }
});

const ACTION_PHASES: Phase[] = ['mafia_shot', 'don_check', 'sheriff_check', 'doctor_heal'];

function addBot(client: TestClient): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:add_bot', undefined);
}

function overrideAction(
  client: TestClient,
  phaseId: string,
  playerId: string,
  targetSeat: number | null,
): Promise<AckResult<HostActionsStatePayload>> {
  return client
    .timeout(5000)
    .emitWithAck('host:override_action', { phaseId, playerId, targetSeat });
}

function lastActions(
  events: Array<{ event: string; payload: unknown }>,
  phase: Phase,
): HostActionsStatePayload | undefined {
  const found = [...events]
    .reverse()
    .find(
      (item) =>
        item.event === 'host:actions_state' &&
        (item.payload as HostActionsStatePayload).phase === phase,
    );
  return found?.payload as HostActionsStatePayload | undefined;
}

describe('Подсказки ведущему в режиме host (v0.17, Б-46…Б-49)', () => {
  it('ночью боты не действуют сами: ведущий видит советы и применяет ходы через host:override_action', async () => {
    server = await startTestServer({
      botOptions: { dayAnnounceDelayMs: 10, voteDelayMs: 20, waitMarginMs: 5_000 },
      gameTiming: {
        nightIntroMs: 600_000,
        mafiaMeetMs: 600_000,
        mafiaShotMs: 600_000,
        donCheckMs: 600_000,
        sheriffCheckMs: 600_000,
        doctorHealMs: 600_000,
        nightResolveMs: 600_000,
        voteMs: 600_000,
        lastWordMs: 600_000,
      },
    });
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));
    for (let index = 0; index < 9; index += 1) {
      await unwrap(addBot(host));
    }
    await unwrap(setSettings(host, { votingMode: 'host' }));
    const events = collectEvents(host);
    await unwrap(startGame(host));

    // dealing → greeting → night_intro → (mafia_meet) → mafia_shot
    let phase: PhaseChangedPayload = await unwrap(hostNext(host));
    for (let guard = 0; guard < 10 && phase.phase !== 'mafia_shot'; guard += 1) {
      phase = await unwrap(hostNext(host));
    }
    expect(phase.phase).toBe('mafia_shot');
    await sleep(40);

    const shot = lastActions(events, 'mafia_shot');
    expect(shot).toBeDefined();
    expect(shot!.aliveSeats).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Мафия n=9 (мафия и дон) — все боты, никто не сходил сам.
    expect(shot!.expected).toHaveLength(2);
    expect(shot!.doneCount).toBe(0);
    expect(shot!.waitingCount).toBe(2);
    const shotAdvice = shot!.recommendations ?? [];
    expect(shotAdvice).toHaveLength(2);
    const shotTarget = shotAdvice[0]!.targetSeat;
    expect(shotTarget).not.toBeNull();
    for (const rec of shotAdvice) {
      expect(rec.action).toBe('shoot');
      expect(rec.targetSeat).toBe(shotTarget);
      expect(rec.text).toBe(`${rec.nick} советует: стрелять в ${shotTarget}`);
    }

    // Ошибки: чужая подфаза, недопустимая цель, не ведущий.
    await expectError(
      overrideAction(host, 'game:0:mafia_shot', shotAdvice[0]!.playerId, shotTarget),
      'E_PHASE_CLOSED',
    );
    await expectError(
      overrideAction(host, shot!.phaseId, shotAdvice[0]!.playerId, 99),
      'E_TARGET_INVALID',
    );
    const stranger = await connectClient(server.url);
    sockets.push(stranger);
    await expectError(
      overrideAction(stranger, shot!.phaseId, shotAdvice[0]!.playerId, shotTarget),
      'E_FORBIDDEN',
    );

    // Применяем советы по одному: каждый актор становится «сделал выбор»,
    // его совет исчезает, остальные советы пересчитываются.
    let updated: HostActionsStatePayload | null = null;
    for (const rec of shotAdvice) {
      updated = await unwrap(
        overrideAction(host, shot!.phaseId, rec.playerId, rec.targetSeat),
      );
      expect(updated.expected.find((entry) => entry.seat === rec.seat)).toMatchObject({
        done: true,
        targetSeat: shotTarget,
      });
    }
    expect(updated!.doneCount).toBe(2);
    expect(updated!.waitingCount).toBe(0);
    expect(updated!.recommendations ?? []).toEqual([]);

    // Дальше ночь: дон, шериф и доктор тоже советуют, ведущий применяет ходы.
    const seenActions: string[] = [];
    let current = await unwrap(hostNext(host));
    for (let guard = 0; guard < 8 && current.phase !== 'morning'; guard += 1) {
      await sleep(40);
      if (ACTION_PHASES.includes(current.phase)) {
        const actions = lastActions(events, current.phase);
        expect(actions).toBeDefined();
        expect(actions!.doneCount).toBe(0);
        const advice = actions!.recommendations ?? [];
        expect(advice.length).toBeGreaterThan(0);
        for (const rec of advice) {
          seenActions.push(rec.action);
          if (rec.action === 'heal') {
            // Ведущий может выбрать другую цель, а не совет бота.
            const other = actions!.aliveSeats!.find((seat) => seat !== rec.targetSeat)!;
            const healed = await unwrap(
              overrideAction(host, actions!.phaseId, rec.playerId, other),
            );
            expect(healed.expected.find((entry) => entry.seat === rec.seat)?.targetSeat).toBe(
              other,
            );
            expect(healed.recommendations ?? []).toEqual([]);
          } else {
            expect(rec.text).toMatch(
              new RegExp(`^${rec.nick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} советует: проверить \\d+$`),
            );
            const applied = await unwrap(
              overrideAction(host, actions!.phaseId, rec.playerId, rec.targetSeat),
            );
            expect(applied.waitingCount).toBe(0);
          }
        }
      }
      current = await unwrap(hostNext(host));
    }
    expect(current.phase).toBe('morning');
    expect(seenActions).toContain('check');
    expect(seenActions).toContain('heal');
  });

  it('в режиме app советы не приходят, боты действуют сами (Б-46)', async () => {
    server = await startTestServer({
      botOptions: { dayAnnounceDelayMs: 10, voteDelayMs: 20, waitMarginMs: 5_000 },
      gameTiming: {
        nightIntroMs: 600_000,
        mafiaMeetMs: 600_000,
        mafiaShotMs: 600_000,
        donCheckMs: 600_000,
        sheriffCheckMs: 600_000,
        doctorHealMs: 600_000,
        nightResolveMs: 600_000,
        voteMs: 600_000,
        lastWordMs: 600_000,
      },
    });
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));
    for (let index = 0; index < 5; index += 1) {
      await unwrap(addBot(host));
    }
    await unwrap(setSettings(host, { votingMode: 'app' }));
    const events = collectEvents(host);
    await unwrap(startGame(host));

    let phase: PhaseChangedPayload = await unwrap(hostNext(host));
    for (let guard = 0; guard < 10 && phase.phase !== 'mafia_shot'; guard += 1) {
      phase = await unwrap(hostNext(host));
    }
    expect(phase.phase).toBe('mafia_shot');
    await sleep(80);
    const shot = lastActions(events, 'mafia_shot');
    expect(shot).toBeDefined();
    expect(shot!.recommendations ?? []).toEqual([]);
    expect(shot!.doneCount).toBe(shot!.expected.length);
  });
});
