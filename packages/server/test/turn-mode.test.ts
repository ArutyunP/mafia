import { afterEach, describe, expect, it } from 'vitest';
import type {
  AckResult,
  DayTurnPayload,
  GreetingTurnPayload,
  PhaseChangedPayload,
  RoomStatePayload,
  SpeechPayload,
} from '../src/protocol.js';
import {
  closeClients,
  collectEvents,
  connectClient,
  createRoom,
  hostNext,
  setSettings,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForEvent,
  type TestClient,
  type TestServer,
} from './helpers.js';

let server: TestServer;
const sockets: TestClient[] = [];

afterEach(async () => {
  closeClients(sockets.splice(0));
  await server?.close();
});

type Client = TestClient;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function addBot(client: TestClient): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:add_bot', undefined);
}

function greetingNext(client: Client): Promise<AckResult<PhaseChangedPayload>> {
  return client.timeout(5000).emitWithAck('host:greeting_next');
}

function dayNext(client: Client): Promise<AckResult<PhaseChangedPayload>> {
  return client.timeout(5000).emitWithAck('host:day_next');
}

function speechPhrase(
  client: Client,
  phraseId: string,
  targetSeat: number | null,
): Promise<AckResult<SpeechPayload>> {
  return client.timeout(5000).emitWithAck('speech:phrase', { phraseId, targetSeat });
}

async function advanceToPhase(host: TestClient, target: string, maxSteps = 40): Promise<PhaseChangedPayload> {
  let phase = await unwrap(hostNext(host));
  for (let step = 0; step < maxSteps && phase.phase !== target; step += 1) {
    if (phase.phase === 'finished') {
      break;
    }
    phase = await unwrap(hostNext(host));
  }
  if (phase.phase !== target) {
    throw new Error(`Не дошли до ${target}, текущая ${phase.phase}`);
  }
  return phase;
}

describe('Этап 1.3 (Д-1…Д-3): голосовое знакомство по очереди', () => {
  it('ведущий передаёт ход, после всех — «Общее обсуждение», затем первая ночь', async () => {
    server = await startTestServer();
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(setSettings(lobby.host, { turnMode: true }));

    const turns: GreetingTurnPayload[] = [];
    lobby.host.on('greeting:turn', (payload) => turns.push(payload));

    await unwrap(startGame(lobby.host));
    const greeting = await unwrap(hostNext(lobby.host));
    expect(greeting.phase).toBe('greeting');
    await sleep(20);
    expect(turns.at(-1)).toMatchObject({ mode: 'intro', speakerSeat: 1, index: 0, total: 5 });
    expect(turns.at(-1)?.deadlineAt).not.toBeNull();

    for (let seat = 2; seat <= 5; seat += 1) {
      await unwrap(greetingNext(lobby.host));
      await sleep(10);
      expect(turns.at(-1)).toMatchObject({ mode: 'intro', speakerSeat: seat });
    }
    // Все выступили — кнопка «Передать ход» стала «Общее обсуждение».
    await unwrap(greetingNext(lobby.host));
    await sleep(10);
    expect(turns.at(-1)).toMatchObject({ mode: 'ready', speakerSeat: null });
    expect(turns.at(-1)?.deadlineAt).toBeNull();

    const speechPromise = waitForEvent(lobby.host, 'speech');
    await unwrap(greetingNext(lobby.host));
    await sleep(10);
    expect(turns.at(-1)).toMatchObject({ mode: 'discussion' });
    // В общем обсуждении любой живой игрок может написать фразу в чат комнаты.
    const turnsBeforeSpeech = turns.length;
    const phrase = await unwrap(speechPhrase(lobby.players[1]!.client, 'o_hello', null));
    expect(phrase.kind).toBe('chat_other');
    const speech = await speechPromise;
    expect(speech).toMatchObject({ seat: 2, text: 'Приятно познакомиться, играем на победу города!' });
    await sleep(20);
    // Реплика в фазе не рассылает greeting:turn повторно (этап 1.3.1: нет дубля озвучки).
    expect(turns.length).toBe(turnsBeforeSpeech);

    const night = await unwrap(hostNext(lobby.host));
    expect(night.phase).toBe('night_intro');
    expect(night.roundNo).toBe(1);
  });

  it('по таймеру слово переходит следующему игроку', async () => {
    server = await startTestServer({ gameTiming: { greetingMs: 60 } });
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(setSettings(lobby.host, { turnMode: true }));
    const turns: GreetingTurnPayload[] = [];
    lobby.host.on('greeting:turn', (payload) => turns.push(payload));

    await unwrap(startGame(lobby.host));
    await unwrap(hostNext(lobby.host));
    await sleep(20);
    expect(turns.at(-1)?.speakerSeat).toBe(1);
    // По таймеру слово уходит со 2-го места дальше; под нагрузкой успевает
    // пройти и несколько шагов, поэтому проверяем сам факт автопередачи.
    await sleep(90);
    expect(turns.some((turn) => turn.mode === 'intro' && turn.speakerSeat === 2)).toBe(true);
    expect(turns.at(-1)?.speakerSeat).not.toBe(1);
  });

  it('бот представляется сам, а в общем обсуждении высказывает подозрение', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));
    for (let index = 0; index < 5; index += 1) {
      await unwrap(addBot(host));
    }
    await unwrap(setSettings(host, { votingMode: 'app', turnMode: true }));
    const speeches: SpeechPayload[] = [];
    host.on('speech', (payload) => speeches.push(payload));

    await unwrap(startGame(host));
    await unwrap(hostNext(host)); // greeting
    await sleep(1_100);
    const intro = speeches.find((item) => item.kind === 'greeting_intro');
    expect(intro).toBeDefined();
    expect(intro?.seat).toBe(1);
    expect(intro?.phraseIds).toEqual([]);
    expect(intro?.text).toContain('Я игрок №1');

    // Передаём ход остальным четырём ботам и открываем общее обсуждение.
    for (let index = 0; index < 4; index += 1) {
      await unwrap(greetingNext(host));
    }
    await unwrap(greetingNext(host)); // ready
    await unwrap(greetingNext(host)); // discussion
    await sleep(3_300);
    const suspicion = speeches.find((item) => item.kind === 'greeting_suspicion');
    expect(suspicion).toBeDefined();
    expect(suspicion?.targetSeat).not.toBeNull();
    // Классическая (P41) или альтернативная (P61) формулировка обвинения.
    expect(['P41', 'P61']).toContain(suspicion?.phraseIds[0]);
  });
});

describe('Этап 1.3 (Д-5…Д-7): день по очереди', () => {
  it('чат и выставление доступны всем, «Следующий», day:pass и автопереход к оправданиям', async () => {
    server = await startTestServer();
    const lobby = await setupLobby(server, 5);
    sockets.push(...lobby.sockets);
    await unwrap(setSettings(lobby.host, { votingMode: 'app', turnMode: true }));
    const turns: DayTurnPayload[] = [];
    lobby.host.on('day:turn', (payload) => turns.push(payload));
    const events = collectEvents(lobby.host);

    await unwrap(startGame(lobby.host));
    await advanceToPhase(lobby.host, 'day');
    await sleep(20);
    expect(turns.at(-1)).toMatchObject({ speakerSeat: 1, index: 0, total: 5, isLast: false });

    // Этап 1.3.1: фразу чата и выставление может отправить любой живой игрок.
    const foreign = await unwrap(speechPhrase(lobby.players[2]!.client, 'an_suspicious', 2));
    expect(foreign.kind).toBe('chat_accuse');
    const foreignNominate = await lobby.players[2]!.client
      .timeout(5000)
      .emitWithAck('day:nominate', { targetSeats: [2] });
    expect(foreignNominate.ok).toBe(true);

    // Текущий игрок тоже выставляет и может писать фразы чата.
    const ownNominate = await lobby.players[0]!.client
      .timeout(5000)
      .emitWithAck('day:nominate', { targetSeats: [2] });
    expect(ownNominate.ok).toBe(true);
    const phrase = await unwrap(speechPhrase(lobby.players[0]!.client, 'an_suspicious', 2));
    expect(phrase.kind).toBe('chat_accuse');
    expect(phrase.text).toContain('№2');

    // Чужой игрок не может завершить чужой ход, а текущий говорящий — может.
    const foreignPass = await lobby.players[1]!.client
      .timeout(5000)
      .emitWithAck('day:pass');
    expect(foreignPass.ok).toBe(false);
    const ownPass = await lobby.players[0]!.client.timeout(5000).emitWithAck('day:pass');
    expect(ownPass.ok).toBe(true);
    await sleep(10);
    expect(turns.at(-1)).toMatchObject({ speakerSeat: 2 });

    for (let seat = 3; seat <= 5; seat += 1) {
      await unwrap(dayNext(lobby.host));
      await sleep(10);
      expect(turns.at(-1)).toMatchObject({ speakerSeat: seat });
    }
    expect(turns.at(-1)?.isLast).toBe(true);
    // После последнего живого игрока игра сама переходит к оправданиям.
    const defense = await unwrap(dayNext(lobby.host));
    expect(defense.phase).toBe('defense');
    await sleep(20);
    const defenseEvent = events
      .filter((entry) => entry.event === 'day:defense')
      .map((entry) => entry.payload as { speakerSeat: number | null })
      .at(-1);
    expect(defenseEvent?.speakerSeat).toBe(2);
  });

  it('бот на своём ходу говорит подозрение и анализ, выставляет кандидатов; последний — автопереход', async () => {
    server = await startTestServer();
    const host = await connectClient(server.url);
    sockets.push(host);
    await unwrap(createRoom(host));
    for (let index = 0; index < 5; index += 1) {
      await unwrap(addBot(host));
    }
    await unwrap(setSettings(host, { votingMode: 'app', turnMode: true }));
    const events = collectEvents(host);
    const speeches: SpeechPayload[] = [];
    host.on('speech', (payload) => speeches.push(payload));

    await unwrap(startGame(host));
    await advanceToPhase(host, 'day');
    // Первый бот (место 1) на своём ходу сообщает итог ночи, говорит подозрение
    // и анализ, затем выставляет кандидатов.
    const analysis = await waitForEvent(
      host,
      'speech',
      (payload) => payload.seat === 1 && payload.kind === 'analyze_suspicious',
    );
    expect(analysis.text).toMatch(/Этой ночью/);
    await sleep(100);
    const firstSpeeches = speeches.filter((item) => item.seat === 1).map((item) => item.kind);
    expect(
      firstSpeeches.some(
        (kind) =>
          kind === 'morning_killed_news' || kind === 'morning_quiet' || kind === 'morning_lucky',
      ),
    ).toBe(true);
    expect(firstSpeeches).toContain('accuse_suspicious');
    expect(firstSpeeches).toContain('analyze_suspicious');
    const nominationEvents = events
      .filter((entry) => entry.event === 'day:nominations')
      .map((entry) => entry.payload as { nominations: Array<{ voterSeat: number; targetSeats: number[] }> });
    const firstBotVoted = nominationEvents
      .flatMap((payload) => payload.nominations)
      .some((item) => item.voterSeat === 1);
    expect(firstBotVoted).toBe(true);
    // Передаём слово до последнего бота: он после своих реплик сам запустит оправдания.
    for (let step = 0; step < 4; step += 1) {
      const current = await unwrap(dayNext(host));
      if (current.phase !== 'day') {
        break;
      }
    }
    await sleep(800);
    const phases = events
      .filter((entry) => entry.event === 'phase:changed')
      .map((entry) => (entry.payload as PhaseChangedPayload).phase);
    expect(['defense', 'vote']).toContain(phases.at(-1));
  });
});
