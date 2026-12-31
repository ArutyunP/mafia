import { afterEach, describe, expect, it } from 'vitest';
import type {
  AckResult,
  GameFinishedPayload,
  HostRoomsPayload,
  PhaseChangedPayload,
  RoomStatePayload,
  VoteStatePayload,
} from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  createRoom,
  expectError,
  hostNext,
  joinRoom,
  setSettings,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForEvent,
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

function addBot(client: TestClient, nick?: string): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:add_bot', nick === undefined ? undefined : { nick });
}

function addBotWithProfile(
  client: TestClient,
  profile: string,
): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:add_bot', {
    profile: profile as 'novice' | 'analyst' | 'aggressor',
  });
}

function setBotProfile(
  client: TestClient,
  playerId: string,
  profile: string,
): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:set_bot_profile', {
    playerId,
    profile: profile as 'novice' | 'analyst' | 'aggressor',
  });
}

function hostRooms(client: TestClient, tokens: string[]): Promise<AckResult<HostRoomsPayload>> {
  return client.timeout(5000).emitWithAck('host:rooms', { tokens });
}

describe('Боты в лобби', () => {
  it('ведущий добавляет бота: ник по умолчанию, свой ник, дубликат отклоняется', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    const created = await unwrap(createRoom(host));

    const first = await unwrap(addBot(host));
    const second = await unwrap(addBot(host));
    const named = await unwrap(addBot(host, 'Альфа'));

    expect(first.players.map((p) => [p.nick, p.isBot])).toEqual([['Бот 1', true]]);
    expect(second.players.map((p) => p.nick)).toEqual(['Бот 1', 'Бот 2']);
    expect(named.players.at(-1)).toMatchObject({ nick: 'Альфа', isBot: true, seat: 3 });

    await expectError(addBot(host, 'альфа'), 'E_NICK_INVALID');
    expect(created.code).toHaveLength(6);
  });

  it('в комнате не больше 20 игроков с ботами', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));

    for (let index = 0; index < 20; index += 1) {
      await unwrap(addBot(host));
    }

    await expectError(addBot(host), 'E_ROOM_FULL');
  });

  it('join с ботами в лобби показывает isBot и не считает их подключёнными', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    const created = await unwrap(createRoom(host));
    await unwrap(addBot(host, 'Робот'));

    const guest = await connectClient(server.url);
    sockets.push(guest);
    const joined = await unwrap(joinRoom(guest, created.code, 'Гость'));

    expect(joined.state.players).toEqual([
      expect.objectContaining({ nick: 'Робот', isBot: true }),
      expect.objectContaining({ nick: 'Гость', isBot: false }),
    ]);
  });

  it('профиль бота: по умолчанию аналитик, задаётся при добавлении, меняется ведущим (v0.16, Б-45)', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    const created = await unwrap(createRoom(host));

    const def = await unwrap(addBot(host));
    expect(def.players[0]).toMatchObject({ isBot: true, botProfile: 'analyst' });
    const novice = await unwrap(addBotWithProfile(host, 'novice'));
    expect(novice.players[1]).toMatchObject({ isBot: true, botProfile: 'novice' });
    const changed = await unwrap(
      setBotProfile(host, def.players[0]!.id, 'aggressor'),
    );
    expect(changed.players[0]).toMatchObject({ botProfile: 'aggressor' });

    await expectError(setBotProfile(host, def.players[0]!.id, 'nope'), 'E_SETTINGS_INVALID');
    await expectError(addBotWithProfile(host, 'nope'), 'E_SETTINGS_INVALID');
    await expectError(
      setBotProfile(host, 'no-such-player', 'aggressor'),
      'E_NOT_FOUND',
    );

    // Профиль задаётся только боту: игроку-человеку — E_FORBIDDEN.
    const guest = await connectClient(server.url);
    sockets.push(guest);
    const joined = await unwrap(joinRoom(guest, created.code, 'Гость'));
    const human = joined.state.players.find((player) => !player.isBot)!;
    expect(human.botProfile).toBeUndefined();
    await expectError(setBotProfile(host, human.id, 'novice'), 'E_FORBIDDEN');
  });

  it('профили ботов сохраняются в game:started и меняются только в лобби', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));
    for (let index = 0; index < 4; index += 1) {
      await unwrap(addBot(host));
    }
    await unwrap(addBotWithProfile(host, 'novice'));
    const started = await unwrap(startGame(host));
    expect(started.players.every((player) => player.isBot)).toBe(true);
    expect(started.players.map((player) => player.botProfile)).toEqual([
      'analyst',
      'analyst',
      'analyst',
      'analyst',
      'novice',
    ]);

    const bot = started.players[0]!;
    await expectError(setBotProfile(host, bot.id, 'aggressor'), 'E_GAME_STARTED');
  });
});

describe('Мои комнаты и несколько партий', () => {
  it('host:rooms возвращает сводку по сохранённым токенам (не больше 10)', async () => {
    server = await startTestServer();
    const host1 = await connectClient(server.url);
    const host2 = await connectClient(server.url);
    sockets.push(host1, host2);
    const room1 = await unwrap(createRoom(host1));
    const room2 = await unwrap(createRoom(host2));

    const summary = await unwrap(
      hostRooms(host1, [room1.hostToken, room2.hostToken, 'чужой-токен']),
    );

    expect(summary.rooms).toHaveLength(2);
    const first = summary.rooms.find((room) => room.token === room1.hostToken)!;
    const second = summary.rooms.find((room) => room.token === room2.hostToken)!;
    expect(first).toMatchObject({
      code: room1.code,
      status: 'open',
      running: false,
      finished: false,
      phase: null,
      roundNo: null,
    });
    expect(second.code).toBe(room2.code);

    const more = Array.from({ length: 12 }, (_, index) => `token-${index}`);
    const limited = await unwrap(hostRooms(host1, more));
    expect(limited.rooms).toHaveLength(0);
  });

  it('идущая партия в одной комнате не мешает создать и начать партию в другой', async () => {
    server = await startTestServer();
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(startGame(lobby.host));

    // Вторая комната у того же ведущего: новая комната, а не возврат в первую.
    const second = await unwrap(createRoom(lobby.host));
    expect(second.code).not.toBe(lobby.code);
    for (let index = 0; index < 5; index += 1) {
      await unwrap(addBot(lobby.host, `Бот ${index + 1}`));
    }
    const startedSecond = await unwrap(startGame(lobby.host));
    expect(startedSecond.players).toHaveLength(5);
    expect(startedSecond.players.every((player) => player.isBot)).toBe(true);

    // Первая комната по-прежнему в идущей партии.
    const summary = await unwrap(hostRooms(lobby.host, [lobby.hostToken, second.hostToken]));
    expect(summary.rooms).toHaveLength(2);
    for (const room of summary.rooms) {
      expect(room.running).toBe(true);
      expect(room.phase).not.toBeNull();
    }
  });
});

describe('Досрочное завершение партии', () => {
  it('host:abort завершает игру, рассылает game:aborted и финальный экран aborted', async () => {
    server = await startTestServer();
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(startGame(lobby.host));

    const abortedPromise = waitForEvent(lobby.host, 'game:aborted');
    const finishedPromise = waitForEvent(lobby.host, 'game:finished');
    const aborted = await unwrap<RoomStatePayload>(
      lobby.host.timeout(5000).emitWithAck('host:abort'),
    );

    expect(aborted.game).toBeNull();
    expect(await abortedPromise).toEqual({ reason: 'host_aborted' });
    const finished: GameFinishedPayload = await finishedPromise;
    expect(finished.winner).toBe('aborted');

    // После досрочного завершения можно начать новую партию в той же комнате.
    const restarted = await unwrap(startGame(lobby.host));
    expect(restarted.phase).toBe('dealing');
  });

  it('досрочное завершение доступно только ведущему', async () => {
    server = await startTestServer();
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(startGame(lobby.host));

    await expectError(
      lobby.players[0]!.client.timeout(5000).emitWithAck('host:abort'),
      'E_FORBIDDEN',
    );
  });
});

describe('Встроенные боты играют партию', () => {
  it('все-ботовая партия на 5: ночь, голосование и последнее слово идут без людей', async () => {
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

    const morningPromise = waitForEvent(host, 'morning:result');
    await unwrap(startGame(host));

    // dealing → greeting → night_intro → (mafia_meet) → mafia_shot
    const seen: string[] = [];
    for (let guard = 0; guard < 8; guard += 1) {
      const current = await unwrap(hostNext(host));
      seen.push(current.phase);
      if (current.phase === 'mafia_shot') {
        break;
      }
    }
    expect(seen).toContain('greeting');
    expect(seen).toContain('night_intro');
    expect(seen.at(-1)).toBe('mafia_shot');
    await sleep(30); // бот-мафия стреляет

    // mafia_shot → doctor_heal (на 5 шерифа нет)
    let phase: PhaseChangedPayload = await unwrap(hostNext(host));
    expect(phase.phase).toBe('doctor_heal');
    await sleep(400); // бот-доктор лечит

    phase = await unwrap(hostNext(host));
    expect(phase.phase).toBe('night_resolve');
    phase = await unwrap(hostNext(host));
    expect(phase.phase).toBe('morning');
    const morning = await morningPromise;
    expect(morning.killedSeat === null || typeof morning.killedSeat === 'number').toBe(true);

    phase = await unwrap(hostNext(host));
    expect(phase.phase).toBe('day');
    phase = await unwrap(hostNext(host));
    // Боты выставляют кандидатов (Б-20, Б-24): день переходит в оправдания, затем в голосование.
    for (let guard = 0; guard < 10 && phase.phase !== 'vote'; guard += 1) {
      phase = await unwrap(hostNext(host));
    }
    expect(phase.phase).toBe('vote');

    const hostEvents = collectEvents(host);
    await sleep(150); // боты голосуют (voteDelayMs = 20)
    const voteStates = hostEvents
      .filter((event) => event.event === 'vote:state')
      .map((event) => event.payload as VoteStatePayload);
    expect(voteStates.length).toBeGreaterThan(0);
    const aliveCount = morning.killedSeat === null ? 5 : 4;
    expect(voteStates.at(-1)?.total).toBe(aliveCount);
    expect(voteStates.at(-1)?.votedCount).toBe(aliveCount);
  });
});
