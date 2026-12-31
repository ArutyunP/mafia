import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyCommand, createGame, isMafiaRole } from '@mafia/core';
import type {
  BotProfile,
  Command,
  Composition,
  GameState,
  Phase,
  Settings,
  SpeechKind,
} from '@mafia/core';
import {
  BOT_SILENCE_PERCENT,
  BotService,
  botProfileOf,
  pickDonTarget,
  sheriffReportScript,
  shouldBotStaySilent,
  speechDelayRange,
  speechScript,
  suspicionScores,
  trustedSheriffSeat,
} from '../src/game/bot-service.js';
import type { GameService } from '../src/game/game-service.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Тот же FNV-1a, что в `bot-service.ts`: проверяем детерминированную «веру» ботов. */
function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function game(options: {
  n: number;
  composition?: Composition;
  settings?: Partial<Settings>;
}): GameState {
  return createGame({
    players: Array.from({ length: options.n }, (_, index) => ({
      id: `p${index + 1}`,
      nick: `Игрок ${index + 1}`,
    })),
    composition: options.composition,
    settings: { votingMode: 'app', ...options.settings },
    seed: 7,
  });
}

function applyOk(state: GameState, command: Command): GameState {
  const result = applyCommand(state, command);
  if (result.error) {
    throw new Error(`${command.type}: ${result.error.code} ${result.error.message}`);
  }
  return result.state;
}

function next(state: GameState, now = 1_000): GameState {
  return applyOk(state, { type: 'next', now });
}

function advanceTo(state: GameState, phase: Phase): GameState {
  let current = state;
  for (let step = 0; step < 30; step += 1) {
    if (current.phase === phase) {
      return current;
    }
    current = next(current);
  }
  throw new Error(`Не дошли до ${phase}, текущая ${current.phase}`);
}

/** Публичное событие в журнал партии для проверки матрицы подозрений (Б-27). */
function pushLog(
  state: GameState,
  type: string,
  payload: Record<string, unknown>,
  options: { round?: number; visibility?: string; phase?: Phase } = {},
): void {
  state.seq += 1;
  state.log.push({
    seq: state.seq,
    round: options.round ?? state.round,
    phase: options.phase ?? 'day',
    type,
    visibility: options.visibility ?? 'all',
    payload,
  } as unknown as (typeof state.log)[number]);
}

function rolePlayer(state: GameState, role: 'mafia' | 'don' | 'sheriff' | 'doctor' | 'civilian') {
  const player = state.players.find((item) => item.role === role);
  if (!player) {
    throw new Error(`Нет роли ${role}`);
  }
  return player;
}

function rolePlayers(state: GameState, role: 'mafia' | 'don' | 'sheriff' | 'doctor' | 'civilian') {
  return state.players.filter((item) => item.role === role);
}

function setBots(state: GameState, roles: Array<'mafia' | 'don' | 'sheriff' | 'doctor' | 'civilian'>, value = true): void {
  for (const player of state.players) {
    if (roles.includes(player.role as (typeof roles)[number])) {
      player.isBot = value;
    }
  }
}

interface Recorded {
  shots: Array<{ actorId: string; targetSeat: number | null; phaseId: string }>;
  speeches: Array<{
    actorId: string;
    kind: SpeechKind;
    targetSeat: number | null;
    text: string;
    phraseIds: string[];
  }>;
  votes: Array<{ actorId: string; roundNo: number; targetSeat: number | null; abstain: boolean }>;
  nominations: Array<{ actorId: string; targetSeats: number[] }>;
}

function fakeGame(state: GameState, pending = new Map<string, number | null>()) {
  const recorded: Recorded = { shots: [], speeches: [], votes: [], nominations: [] };
  let current = state;
  const service = {
    onPhase: () => () => {},
    onNightAction: () => () => {},
    botContext: () => ({
      code: 'ABC123',
      state: current,
      pending: new Map(pending),
    }),
    submitNightAction: (
      _roomId: string,
      _code: string,
      actorId: string,
      phaseId: string,
      targetSeat: number | null,
    ) => {
      recorded.shots.push({ actorId, targetSeat, phaseId });
      pending.set(actorId, targetSeat);
    },
    speak: (
      _roomId: string,
      _code: string,
      actorId: string,
      kind: SpeechKind,
      targetSeat: number | null,
      text: string,
      phraseIds: string[],
    ) => {
      recorded.speeches.push({ actorId, kind, targetSeat, text, phraseIds });
      // Как в GameService.speak: реплика попадает в журнал партии.
      current.log.push({
        type: 'player_speech',
        visibility: 'all',
        round: current.round,
        payload: { actorId, kind, targetSeat, text, phraseIds, at: 1_000 },
      } as unknown as (typeof current.log)[number]);
    },
    castVote: (
      _roomId: string,
      _code: string,
      actorId: string,
      roundNo: number,
      targetSeat: number | null,
      abstain: boolean,
    ) => {
      recorded.votes.push({ actorId, roundNo, targetSeat, abstain });
    },
    nominate: (
      _roomId: string,
      _code: string,
      actorId: string,
      targetSeats: number[],
    ) => {
      const result = applyCommand(current, { type: 'nominate', actorId, targetSeats });
      if (result.error) {
        throw new Error(`${result.error.code} ${result.error.message}`);
      }
      current = result.state;
      recorded.nominations.push({ actorId, targetSeats: [...targetSeats] });
    },
  };
  return { service: service as unknown as GameService, recorded, pending };
}

const COMP_8: Composition = { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 4 };
// Дон входит в общее число мафии: 2 обычные мафии + дон.
const COMP_DON: Composition = { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 4 };

/** Ночь, в которой шериф проверяет мафию, затем утро и день. */
function nightThenDay(n = 8, composition: Composition = COMP_8): GameState {
  let state = game({ n, composition });
  state = advanceTo(state, 'sheriff_check');
  const sheriff = rolePlayer(state, 'sheriff');
  const mafia = rolePlayer(state, 'mafia');
  state = applyOk(state, {
    type: 'sheriff_check',
    actorId: sheriff.id,
    targetSeat: mafia.seat,
  });
  return advanceTo(next(state), 'day');
}

describe('BotService: ночные действия', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(
    state: GameState,
    pending?: Map<string, number | null>,
    options: { waitMarginMs?: number; now?: () => number; dayAnnounceDelayMs?: number; voteDelayMs?: number } = {},
  ) {
    const fake = fakeGame(state, pending);
    const bot = new BotService(fake.service, {
      now: options.now ?? (() => 1_000),
      waitMarginMs: options.waitMarginMs ?? 5_000,
      dayAnnounceDelayMs: options.dayAnnounceDelayMs ?? 10,
      voteDelayMs: options.voteDelayMs ?? 10,
      // Исторические тесты проверяют прежние формулировки P26–P46 и полный набор реплик.
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded, pending: fake.pending };
  }

  it('мафия-боты без человека стреляют синхронно одной целью', async () => {
    // Arrange
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'mafia_shot');
    setBots(state, ['mafia']);
    const bots = rolePlayers(state, 'mafia');
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(20);

    // Assert
    expect(recorded.shots).toHaveLength(2);
    expect(recorded.shots[0]!.targetSeat).toBe(recorded.shots[1]!.targetSeat);
    const target = state.players.find((p) => p.seat === recorded.shots[0]!.targetSeat);
    expect(target).toBeDefined();
    expect(isMafiaRole(target!.role)).toBe(false);
    expect(recorded.shots.map((shot) => shot.actorId).sort()).toEqual(bots.map((p) => p.id).sort());
  });

  it('бот-мафия ждёт выбора человека, затем повторяет его', async () => {
    // Arrange: один мафия — человек, второй — бот
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'mafia_shot');
    state.deadlineAt = 1_000 + 60_000;
    const [human, botMafia] = rolePlayers(state, 'mafia');
    human!.isBot = false;
    botMafia!.isBot = true;
    const { bot, recorded, pending } = serviceFor(state);

    // Act: человек ещё не выбрал — бот молчит
    bot.kick('room-1');
    await sleep(20);
    expect(recorded.shots).toHaveLength(0);

    // Человек выбрал — бот повторяет его цель
    const humanTarget = rolePlayer(state, 'civilian').seat;
    pending.set(human!.id, humanTarget);
    bot.kick('room-1');
    await sleep(20);
    expect(recorded.shots).toEqual([
      { actorId: botMafia!.id, targetSeat: humanTarget, phaseId: state.phaseId },
    ]);
  });

  it('если человек-мафия не успел, бот стреляет сам до дедлайна', async () => {
    // Arrange
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'mafia_shot');
    state.deadlineAt = 1_000 + 100;
    const [human, botMafia] = rolePlayers(state, 'mafia');
    human!.isBot = false;
    botMafia!.isBot = true;
    const { bot, recorded } = serviceFor(state, undefined, { waitMarginMs: 30 });

    // Act: ждём таймер ожидания (100 - 30 = 70 мс)
    bot.kick('room-1');
    expect(recorded.shots).toHaveLength(0);
    await sleep(120);

    // Assert
    expect(recorded.shots).toHaveLength(1);
    expect(recorded.shots[0]!.actorId).toBe(botMafia!.id);
    expect(recorded.shots[0]!.targetSeat).not.toBeNull();
  });

  it('дон нашёл шерифа — вся мафия стреляет в шерифа, даже если есть человек', async () => {
    // Arrange: ночь 1 — дон проверяет шерифа
    let state = game({ n: 9, composition: COMP_DON });
    state = advanceTo(state, 'don_check');
    const don = rolePlayer(state, 'don');
    const sheriff = rolePlayer(state, 'sheriff');
    state = applyOk(state, { type: 'don_check', actorId: don.id, targetSeat: sheriff.seat });
    expect(state.log.some((e) => e.type === 'don_check' && e.payload.answer === 'sheriff')).toBe(true);

    // Доводим до ночи 2: ночь → день → голосование без изгнания → ночь 2
    state = advanceTo(state, 'night_resolve');
    state = advanceTo(next(state), 'day');
    state = next(state);
    state = applyOk(state, { type: 'close_vote' });
    state = advanceTo(next(state), 'mafia_shot');
    expect(state.round).toBe(2);

    // Оставляем одного мафия-человека без выбора, боты должны стрелять сразу
    const mafia = rolePlayers(state, 'mafia');
    const human = mafia[0]!;
    human.isBot = false;
    for (const m of mafia.slice(1)) {
      m.isBot = true;
    }
    const donNow = rolePlayer(state, 'don');
    donNow.isBot = true;
    const bots = [...mafia.slice(1), donNow];
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(20);

    // Assert
    expect(recorded.shots.map((shot) => shot.actorId).sort()).toEqual(bots.map((p) => p.id).sort());
    for (const shot of recorded.shots) {
      expect(shot.targetSeat).toBe(sheriff.seat);
    }
    expect(recorded.shots.some((shot) => shot.actorId === human.id)).toBe(false);
  });

  it('доктор-бот лечит раскрывшегося шерифа с учётом запрета двух ночей подряд', async () => {
    // Arrange: ночь 1 → день, шериф раскрывается → ночь 2, доктор-бот
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'day');
    const sheriff = rolePlayer(state, 'sheriff');
    state = applyOk(state, {
      type: 'speech',
      actorId: sheriff.id,
      kind: 'sheriff_reveal',
      targetSeat: null,
      text: 'Я шериф.',
      phraseIds: ['P29'],
    });
    state = next(state);
    state = applyOk(state, { type: 'close_vote' });
    state = advanceTo(next(state), 'doctor_heal');
    expect(state.round).toBe(2);
    setBots(state, ['doctor']);
    const doctor = rolePlayer(state, 'doctor');
    const { bot, recorded, pending } = serviceFor(state);

    // Act: шерифа можно лечить
    bot.kick('room-1');
    await sleep(320);
    expect(recorded.shots).toEqual([
      { actorId: doctor.id, targetSeat: sheriff.seat, phaseId: state.phaseId },
    ]);

    // Act: шерифа лечили прошлой ночью — теперь нельзя
    recorded.shots.length = 0;
    pending.delete(doctor.id);
    state.doctorLastTargetId = sheriff.id;
    state.doctorLastRound = state.round - 1;
    bot.kick('room-1');
    await sleep(320);
    expect(recorded.shots).toHaveLength(1);
    expect(recorded.shots[0]!.targetSeat).not.toBe(sheriff.seat);
    expect(recorded.shots[0]!.targetSeat).not.toBeNull();
  });
});

describe('BotService: день, речь и голосование', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(
    state: GameState,
    pending?: Map<string, number | null>,
    options: { speechDelayMinMs?: number; speechDelayMaxMs?: number } = {},
  ) {
    const fake = fakeGame(state, pending);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: options.speechDelayMinMs ?? 1_000,
      speechDelayMaxMs: options.speechDelayMaxMs ?? 3_000,
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded };
  }

  it('шериф-бот объявляет днём, что проверил игрока N — он мафия', async () => {
    // Arrange
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    setBots(state, ['sheriff']);
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(40);

    // Assert
    expect(recorded.speeches).toHaveLength(1);
    const speech = recorded.speeches[0]!;
    expect(speech).toMatchObject({
      actorId: sheriff.id,
      kind: 'sheriff_found_mafia',
      targetSeat: mafia.seat,
    });
    expect(speech.text).toBe(`Я шериф. Ночью я проверил игрока ${mafia.seat} — он мафия.`);
    expect(speech.phraseIds).toEqual(['P26', `n${String(mafia.seat).padStart(2, '0')}`, 'P27']);

    // Повторный kick не дублирует объявление (реплика уже в журнале).
    recorded.speeches.length = 0;
    bot.kick('room-1');
    await sleep(40);
    expect(recorded.speeches).toHaveLength(0);
  });

  it('шериф-бот откладывает мирную проверку без угрозы и объявляет её при угрозе выставления (Б-36)', async () => {
    // Arrange: ночью шериф проверил мирного
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'sheriff_check');
    const sheriff = rolePlayer(state, 'sheriff');
    const civilian = rolePlayer(state, 'civilian');
    state = applyOk(state, {
      type: 'sheriff_check',
      actorId: sheriff.id,
      targetSeat: civilian.seat,
    });
    state = advanceTo(next(state), 'day');
    setBots(state, ['sheriff']);

    // Act 1: угрозы выставления нет — шериф молчит (откладывает вскрытие).
    const silent = serviceFor(state);
    silent.bot.kick('room-1');
    await sleep(40);
    expect(silent.recorded.speeches).toHaveLength(0);

    // Act 2: шерифа выставили — угроза, шериф раскрывает мирную проверку.
    pushLog(state, 'nomination_cast', {
      actorId: civilian.id,
      roundNo: state.round,
      targetSeats: [sheriff.seat],
    });
    const { bot, recorded } = serviceFor(state);
    bot.kick('room-1');
    await sleep(40);

    // Assert
    expect(recorded.speeches).toHaveLength(1);
    const speech = recorded.speeches[0]!;
    expect(speech).toMatchObject({
      actorId: sheriff.id,
      kind: 'sheriff_found_civilian',
      targetSeat: civilian.seat,
      text: `Я шериф. Ночью я проверил игрока ${civilian.seat} — он мирный.`,
      phraseIds: ['P26', `n${String(civilian.seat).padStart(2, '0')}`, 'P28'],
    });

    // Повторный kick не дублирует объявление (проверка уже в журнале реплик).
    recorded.speeches.length = 0;
    bot.kick('room-1');
    await sleep(40);
    expect(recorded.speeches).toHaveLength(0);
  });

  it('боты голосуют в приложении: мафия — одной целью, шериф — по находке, остальные — по обвинению', async () => {
    // Arrange
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    // Шериф публично обвиняет мафию
    let day = applyOk(state, {
      type: 'speech',
      actorId: sheriff.id,
      kind: 'sheriff_found_mafia',
      targetSeat: mafia.seat,
      text: `Я шериф. Ночью я проверил игрока ${mafia.seat} — он мафия.`,
      phraseIds: ['P26', `n${String(mafia.seat).padStart(2, '0')}`, 'P27'],
    });
    day = next(day); // vote
    expect(day.phase).toBe('vote');
    // Все — боты
    for (const player of day.players) {
      player.isBot = true;
    }
    const { bot, recorded } = serviceFor(day);

    // Act
    bot.kick('room-1');
    await sleep(40);

    // Assert
    expect(recorded.votes).toHaveLength(day.players.length);
    const mafiaVotes = recorded.votes.filter((vote) => {
      const actor = day.players.find((p) => p.id === vote.actorId)!;
      return isMafiaRole(actor.role);
    });
    expect(mafiaVotes).toHaveLength(2);
    expect(mafiaVotes[0]!.targetSeat).toBe(mafiaVotes[1]!.targetSeat);
    // Обвинённый настоящим шерифом союзник обречён — мафия «сдаёт» его и голосует вместе с городом (Б-31).
    expect(mafiaVotes[0]!.targetSeat).toBe(mafia.seat);

    const sheriffVote = recorded.votes.find((vote) => vote.actorId === sheriff.id)!;
    expect(sheriffVote.targetSeat).toBe(mafia.seat);
    const doctor = rolePlayer(day, 'doctor');
    const doctorVote = recorded.votes.find((vote) => vote.actorId === doctor.id)!;
    expect(doctorVote.targetSeat).toBe(mafia.seat);
  });

  it('боты выставляют кандидатов днём: шериф — найденную мафию, горожане — цель раскрывшегося шерифа', async () => {
    // Arrange: шериф проверил мафию; все — боты
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    for (const player of state.players) {
      player.isBot = true;
    }
    const { bot, recorded } = serviceFor(state);

    // Act: сначала шериф объявляет находку, затем боты выставляют кандидатов
    bot.kick('room-1');
    await sleep(180);

    // Assert
    const sheriffNomination = recorded.nominations.find((item) => item.actorId === sheriff.id);
    expect(sheriffNomination?.targetSeats).toEqual([mafia.seat]);
    for (const nomination of recorded.nominations) {
      const actor = state.players.find((player) => player.id === nomination.actorId)!;
      expect(nomination.targetSeats).not.toContain(actor.seat);
      expect(nomination.targetSeats.length).toBeLessThanOrEqual(2);
    }
    for (const nomination of recorded.nominations) {
      expect(nomination.targetSeats.every((seat) => state.players.some((p) => p.alive && p.seat === seat))).toBe(true);
    }
  });

  it('мирные боты голосуют с учётом публичного заявления шерифа', async () => {
    // Arrange
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    let day = applyOk(state, {
      type: 'speech',
      actorId: sheriff.id,
      kind: 'sheriff_found_mafia',
      targetSeat: mafia.seat,
      text: `Я шериф. Ночью я проверил игрока ${mafia.seat} — он мафия.`,
      phraseIds: ['P26', `n${String(mafia.seat).padStart(2, '0')}`, 'P27'],
    });
    day = next(day); // vote
    for (const player of day.players) {
      player.isBot = true;
    }
    const { bot, recorded } = serviceFor(day);

    // Act
    bot.kick('room-1');
    await sleep(40);

    // Каждый голос должен указывать на допустимую цель.
    const peaceful = day.players.filter(
      (player) => !isMafiaRole(player.role) && player.role !== 'sheriff',
    );
    for (const player of peaceful) {
      const vote = recorded.votes.find((item) => item.actorId === player.id)!;
      expect(vote.targetSeat).not.toBe(player.seat);
      expect(vote.targetSeat === null || day.players.some((p) => p.alive && p.seat === vote.targetSeat)).toBe(true);
      expect(vote.abstain).toBe(vote.targetSeat === null);
    }
    // Шериф всегда голосует по своей находке
    expect(recorded.votes.find((item) => item.actorId === sheriff.id)?.targetSeat).toBe(mafia.seat);
  });

  it('бот-выставленный оправдывается в фазе оправданий', async () => {
    // Arrange
    let state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const target = rolePlayer(state, 'mafia');
    state = applyOk(state, {
      type: 'nominate',
      actorId: sheriff.id,
      targetSeats: [target.seat],
    });
    state = next(state); // defense
    expect(state.phase).toBe('defense');
    const speaker = state.players.find((player) => player.id === target.id)!;
    speaker.isBot = true;
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(250);

    // Assert: мафия в оправдании называет себя мирным жителем без «Я ошибся» (P36)
    expect(recorded.speeches).toHaveLength(1);
    expect(recorded.speeches[0]).toMatchObject({
      actorId: target.id,
      kind: 'claim_civilian',
      text: 'Я обычный мирный житель.',
      phraseIds: ['P36'],
    });
    // Повторный kick не дублирует реплику.
    recorded.speeches.length = 0;
    bot.kick('room-1');
    await sleep(250);
    expect(recorded.speeches).toHaveLength(0);
  });

  it('шериф-бот при вскрытии перечисляет все проверки и их результаты (P26/P35 + число + P27/P28)', () => {
    // Arrange
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    const civilian = rolePlayer(state, 'civilian');
    // В журнал добавлена ещё одна проверка шерифа — мирный.
    state.log.push({
      type: 'sheriff_check',
      visibility: 'private',
      round: state.round,
      payload: {
        actorId: sheriff.id,
        targetSeat: civilian.seat,
        answer: 'civilian',
      },
    } as unknown as (typeof state.log)[number]);

    // Act
    const report = sheriffReportScript([
      { targetSeat: mafia.seat, answer: 'mafia' },
      { targetSeat: civilian.seat, answer: 'civilian' },
    ]);

    // Assert
    expect(report.kind).toBe('sheriff_found_mafia');
    expect(report.targetSeat).toBe(mafia.seat);
    expect(report.text).toBe(
      `Я шериф. Ночью я проверил игрока ${mafia.seat} — он мафия. Я также проверил игрока ${civilian.seat} — он мирный.`,
    );
    expect(report.phraseIds).toEqual([
      'P26',
      `n${String(mafia.seat).padStart(2, '0')}`,
      'P27',
      'P35',
      `n${String(civilian.seat).padStart(2, '0')}`,
      'P28',
    ]);
    // Только мирные проверки: шериф раскрывается как «мирный» по последней цели.
    const peaceful = sheriffReportScript([{ targetSeat: civilian.seat, answer: 'civilian' }]);
    expect(peaceful.kind).toBe('sheriff_found_civilian');
    expect(peaceful.targetSeat).toBe(civilian.seat);
    expect(peaceful.text).toBe(`Я шериф. Ночью я проверил игрока ${civilian.seat} — он мирный.`);
  });

  it('выставленный шериф-бот в оправдании называет все свои проверки', async () => {
    // Arrange: ночью шериф проверил мафию, в журнал добавлена ещё проверка мирного
    let state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    const civilian = rolePlayer(state, 'civilian');
    state.log.push({
      type: 'sheriff_check',
      visibility: 'private',
      round: state.round,
      payload: { actorId: sheriff.id, targetSeat: civilian.seat, answer: 'civilian' },
    } as unknown as (typeof state.log)[number]);
    state = applyOk(state, {
      type: 'nominate',
      actorId: mafia.id,
      targetSeats: [sheriff.seat],
    });
    state = next(state); // defense
    expect(state.phase).toBe('defense');
    const sheriffPlayer = state.players.find((player) => player.id === sheriff.id)!;
    sheriffPlayer.isBot = true;
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(250);

    // Assert
    expect(recorded.speeches).toHaveLength(1);
    expect(recorded.speeches[0]).toMatchObject({
      actorId: sheriff.id,
      kind: 'sheriff_found_mafia',
      targetSeat: mafia.seat,
      text: `Я шериф. Ночью я проверил игрока ${mafia.seat} — он мафия. Я также проверил игрока ${civilian.seat} — он мирный.`,
      phraseIds: [
        'P26',
        `n${String(mafia.seat).padStart(2, '0')}`,
        'P27',
        'P35',
        `n${String(civilian.seat).padStart(2, '0')}`,
        'P28',
      ],
    });
  });

  it('реплики при последнем слове: мафия лжёт, шериф и доктор вскрываются', async () => {
    // Arrange: партия 8 игроков, днём изгоняется выбранный игрок
    const makeLastWord = (targetRole: 'mafia' | 'sheriff' | 'doctor'): GameState => {
      let state = game({ n: 8, composition: COMP_8 });
      state = next(state); // greeting
      state = next(state); // night_intro
      state = next(state); // mafia_meet
      state = next(state); // mafia_shot
      state = next(state); // sheriff_check
      state = next(state); // doctor_heal
      state = next(state); // night_resolve
      state = next(state); // morning
      state = next(state); // day
      state = next(state); // vote
      const target = rolePlayer(state, targetRole);
      for (const player of state.players) {
        if (player.id === target.id) {
          state = applyOk(state, {
            type: 'cast_vote',
            actorId: player.id,
            targetSeat: null,
            abstain: true,
          });
        } else {
          state = applyOk(state, {
            type: 'cast_vote',
            actorId: player.id,
            targetSeat: target.seat,
            abstain: false,
          });
        }
      }
      state = applyOk(state, { type: 'close_vote' });
      expect(state.phase).toBe('last_word');
      return state;
    };

    // Мафия лжёт одной из фраз P31–P33
    {
      const state = makeLastWord('mafia');
      const target = rolePlayer(state, 'mafia');
      target.isBot = true;
      const { bot, recorded } = serviceFor(state);
      bot.kick('room-1');
      await sleep(200);
      expect(recorded.speeches).toHaveLength(1);
      const speech = recorded.speeches[0]!;
      expect(['lie_doctor', 'lie_sheriff', 'lie_civilian']).toContain(speech.kind);
      expect(speech.actorId).toBe(target.id);
      expect(speech.phraseIds[0]).toMatch(/^P3[123]$/);
      expect(speech.text).toMatch(/^Я ошибся\./);
    }

    // Шериф вскрывается
    {
      const state = makeLastWord('sheriff');
      const target = rolePlayer(state, 'sheriff');
      target.isBot = true;
      const { bot, recorded } = serviceFor(state);
      bot.kick('room-1');
      await sleep(200);
      expect(recorded.speeches).toHaveLength(1);
      expect(recorded.speeches[0]).toMatchObject({
        actorId: target.id,
        kind: 'sheriff_reveal',
        phraseIds: ['P29'],
      });
    }

    // Доктор вскрывается
    {
      const state = makeLastWord('doctor');
      const target = rolePlayer(state, 'doctor');
      target.isBot = true;
      const { bot, recorded } = serviceFor(state);
      bot.kick('room-1');
      await sleep(200);
      expect(recorded.speeches).toHaveLength(1);
      expect(recorded.speeches[0]).toMatchObject({
        actorId: target.id,
        kind: 'doctor_reveal',
        phraseIds: ['P30'],
      });
    }
  });

  it('боты реагируют на ночную жертву и тихую ночь (P37–P40)', async () => {
    // Arrange: днём есть публичный morning_result с погибшим игроком 5
    let state = nightThenDay();
    for (const player of state.players) {
      player.isBot = true;
    }
    // Шериф — человек: его проверки не планируют дневные реплики ботов.
    for (const player of state.players) {
      if (player.role === 'sheriff') {
        player.isBot = false;
      }
    }
    state.log.push({
      type: 'morning_result',
      visibility: 'all',
      round: state.round,
      payload: { killedSeat: 5, healed: false },
    } as unknown as (typeof state.log)[number]);
    const { bot, recorded } = serviceFor(state, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });

    // Act
    bot.kick('room-1');
    await sleep(150);

    // Assert: новость и «повезло» — от разных ботов, каждая реплика один раз
    const news = recorded.speeches.find((speech) => speech.kind === 'morning_killed_news');
    expect(news).toBeDefined();
    expect(news).toMatchObject({
      targetSeat: 5,
      text: 'Ночью убили игрока 5. Жаль, он был мирным.',
      phraseIds: ['P37', 'n05', 'P38'],
    });
    const lucky = recorded.speeches.find((speech) => speech.kind === 'morning_lucky');
    expect(lucky).toBeDefined();
    expect(lucky!.actorId).not.toBe(news!.actorId);
    expect(lucky).toMatchObject({ text: 'Повезло, что не меня.', phraseIds: ['P39'] });
    const kinds = recorded.speeches.map((speech) => `${speech.actorId}:${speech.kind}`);
    expect(new Set(kinds).size).toBe(kinds.length);
    const counts = new Map<string, number>();
    for (const speech of recorded.speeches) {
      counts.set(speech.actorId, (counts.get(speech.actorId) ?? 0) + 1);
    }
    for (const count of counts.values()) {
      expect(count).toBeLessThanOrEqual(2);
    }

    // Тихая ночь: один бот говорит P40
    let quietState = nightThenDay();
    for (const player of quietState.players) {
      player.isBot = true;
    }
    for (const player of quietState.players) {
      if (player.role === 'sheriff') {
        player.isBot = false;
      }
    }
    quietState.log.push({
      type: 'morning_result',
      visibility: 'all',
      round: quietState.round,
      payload: { killedSeat: null, healed: true },
    } as unknown as (typeof quietState.log)[number]);
    const quiet = serviceFor(quietState, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });
    quiet.bot.kick('room-1');
    await sleep(150);
    const quietSpeeches = quiet.recorded.speeches.filter(
      (speech) => speech.kind === 'morning_quiet',
    );
    expect(quietSpeeches).toHaveLength(1);
    expect(quietSpeeches[0]).toMatchObject({
      text: 'Ночью никто не погиб. Это подозрительно.',
      phraseIds: ['P40'],
    });
  });

  it('мирные боты называют подозреваемого и выставляют его (Б-24)', async () => {
    // Arrange
    let state = nightThenDay();
    for (const player of state.players) {
      player.isBot = true;
    }
    for (const player of state.players) {
      if (player.role === 'sheriff') {
        player.isBot = false;
      }
    }
    const { bot, recorded } = serviceFor(state, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });

    // Act
    bot.kick('room-1');
    await sleep(150);

    // Assert: не более 2 обвинений горожан; текст, фразы и выставление совпадают
    const townieAccusations = recorded.speeches.filter((speech) => {
      const actor = state.players.find((player) => player.id === speech.actorId);
      return (
        speech.kind === 'accuse_suspicious' &&
        actor !== undefined &&
        (actor.role === 'civilian' || actor.role === 'doctor')
      );
    });
    expect(townieAccusations.length).toBeGreaterThan(0);
    expect(townieAccusations.length).toBeLessThanOrEqual(2);
    for (const speech of townieAccusations) {
      const actor = state.players.find((player) => player.id === speech.actorId)!;
      expect(speech.targetSeat).not.toBeNull();
      expect(speech.targetSeat).not.toBe(actor.seat);
      expect(speech.text).toBe(
        `Я подозреваю игрока ${speech.targetSeat}. Мне кажется, он мафия.`,
      );
      expect(speech.phraseIds).toEqual([
        'P41',
        `n${String(speech.targetSeat).padStart(2, '0')}`,
        'P42',
      ]);
      const nomination = recorded.nominations.find((item) => item.actorId === actor.id);
      expect(nomination?.targetSeats).toEqual([speech.targetSeat]);
    }
  });

  it('мафия-бот защищает выставленного союзника и переводит подозрение на горожанина (Б-25)', async () => {
    // Arrange: горожанин выставил мафию
    let state = nightThenDay();
    for (const player of state.players) {
      player.isBot = true;
    }
    for (const player of state.players) {
      if (player.role === 'sheriff') {
        player.isBot = false;
      }
    }
    const mafia = rolePlayer(state, 'mafia');
    const townie = rolePlayer(state, 'civilian');
    state = applyOk(state, {
      type: 'nominate',
      actorId: townie.id,
      targetSeats: [mafia.seat],
    });
    const { bot, recorded } = serviceFor(state, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });

    // Act
    bot.kick('room-1');
    await sleep(150);

    // Assert: другой бот-мафия защищает союзника (P43 + число + P44)
    const defend = recorded.speeches.find(
      (speech) => speech.kind === 'defend_ally' && speech.targetSeat === mafia.seat,
    );
    expect(defend).toBeDefined();
    expect(defend).toMatchObject({
      text: `Не трогайте игрока ${mafia.seat}. Он не мафия.`,
      phraseIds: ['P43', `n${String(mafia.seat).padStart(2, '0')}`, 'P44'],
    });
    const defender = state.players.find((player) => player.id === defend!.actorId)!;
    expect(isMafiaRole(defender.role)).toBe(true);
    expect(defender.id).not.toBe(mafia.id);

    // И мафия обвиняет горожанина, а не свою
    const mafiaAccusation = recorded.speeches.find((speech) => {
      const actor = state.players.find((player) => player.id === speech.actorId);
      return (
        speech.kind === 'accuse_suspicious' &&
        actor !== undefined &&
        isMafiaRole(actor.role)
      );
    });
    expect(mafiaAccusation).toBeDefined();
    const accused = state.players.find((player) => player.seat === mafiaAccusation!.targetSeat)!;
    expect(isMafiaRole(accused.role)).toBe(false);
  });

  it('в vote_speech бот поддерживает раскрывшихся шерифа и доктора (Б-26)', async () => {
    function tieToVoteSpeech(role: 'sheriff' | 'doctor'): GameState {
      let state = nightThenDay();
      const first = rolePlayer(state, role);
      state = next(state); // vote
      expect(state.phase).toBe('vote');
      const alive = state.players.filter((player) => player.alive);
      const second = alive.find((player) => player.id !== first.id)!;
      let others = 0;
      for (const player of alive) {
        // Себя выставлять целью голоса нельзя; так получается равенство 4:4.
        let targetSeat: number;
        if (player.id === first.id) {
          targetSeat = second.seat;
        } else if (player.id === second.id) {
          targetSeat = first.seat;
        } else {
          targetSeat = others % 2 === 0 ? first.seat : second.seat;
          others += 1;
        }
        state = applyOk(state, {
          type: 'cast_vote',
          actorId: player.id,
          targetSeat,
          abstain: false,
        });
      }
      state = applyOk(state, { type: 'close_vote' });
      expect(state.phase).toBe('vote_speech');
      return state;
    }

    // Arrange: спикер — шериф; остальные горожане — боты
    let sheriffState = tieToVoteSpeech('sheriff');
    const sheriff = rolePlayer(sheriffState, 'sheriff');
    sheriffState.voteSpeech!.speakerIndex = sheriffState.voteSpeech!.candidates.indexOf(
      sheriff.id,
    );
    for (const player of sheriffState.players) {
      player.isBot = true;
    }
    sheriffState = applyOk(sheriffState, {
      type: 'speech',
      actorId: sheriff.id,
      kind: 'sheriff_reveal',
      targetSeat: null,
      text: 'Я шериф.',
      phraseIds: ['P29'],
    });
    const sheriffBot = serviceFor(sheriffState, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });
    sheriffBot.bot.kick('room-1');
    await sleep(220);
    const candidateIds = new Set(sheriffState.voteSpeech!.candidates);
    const sheriffSupport = sheriffBot.recorded.speeches.find(
      (speech) => speech.kind === 'support_sheriff',
    );
    const believers = sheriffState.players.filter(
      (player) =>
        player.isBot &&
        player.alive &&
        (player.role === 'civilian' || player.role === 'doctor') &&
        !candidateIds.has(player.id) &&
        trustedSheriffSeat(sheriffState, player) === sheriff.seat,
    );
    if (believers.length > 0) {
      expect(sheriffSupport).toBeDefined();
      expect(sheriffSupport).toMatchObject({
        targetSeat: sheriff.seat,
        text: 'Я верю, что он шериф.',
        phraseIds: ['P45'],
      });
      expect(believers.map((player) => player.id)).toContain(sheriffSupport!.actorId);
    } else {
      expect(sheriffSupport).toBeUndefined();
    }

    // Спикер — доктор: поддержка P46 без условия веры
    let doctorState = tieToVoteSpeech('doctor');
    const doctor = rolePlayer(doctorState, 'doctor');
    doctorState.voteSpeech!.speakerIndex = doctorState.voteSpeech!.candidates.indexOf(
      doctor.id,
    );
    for (const player of doctorState.players) {
      player.isBot = true;
    }
    doctorState = applyOk(doctorState, {
      type: 'speech',
      actorId: doctor.id,
      kind: 'doctor_reveal',
      targetSeat: null,
      text: 'Я доктор.',
      phraseIds: ['P30'],
    });
    const doctorBot = serviceFor(doctorState, undefined, {
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
    });
    doctorBot.bot.kick('room-1');
    await sleep(220);
    const doctorSupport = doctorBot.recorded.speeches.find(
      (speech) => speech.kind === 'support_doctor',
    );
    expect(doctorSupport).toBeDefined();
    expect(doctorSupport).toMatchObject({
      targetSeat: doctor.seat,
      text: 'Я верю, что он доктор.',
      phraseIds: ['P46'],
    });
  });

  it('speechScript собирает текст и цепочку фраз с номером игрока', () => {
    expect(speechScript('sheriff_found_mafia', 3)).toEqual({
      text: 'Я шериф. Ночью я проверил игрока 3 — он мафия.',
      phraseIds: ['P26', 'n03', 'P27'],
    });
    expect(speechScript('sheriff_found_civilian', 12)).toEqual({
      text: 'Я шериф. Ночью я проверил игрока 12 — он мирный.',
      phraseIds: ['P26', 'n12', 'P28'],
    });
    expect(speechScript('lie_sheriff', null)).toEqual({
      text: 'Я ошибся. Я шериф.',
      phraseIds: ['P32'],
    });
  });
});

describe('BotService: матрица подозрений и память партии (Б-27, Б-28)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(
    state: GameState,
    options: { speechDelayMinMs?: number; speechDelayMaxMs?: number } = {},
  ) {
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: options.speechDelayMinMs ?? 1_000,
      speechDelayMaxMs: options.speechDelayMaxMs ?? 3_000,
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded };
  }

  it('матрица подозрений: действия против мирных и мафии (Б-27)', () => {
    const state = game({ n: 8, composition: COMP_8 });
    const baseline = suspicionScores(state);
    const [c1, c2, c3, c4] = rolePlayers(state, 'civilian');
    const [m1, m2] = rolePlayers(state, 'mafia');

    // Круг 1: c1 выставил c2, c3 обвинил c2; c2 изгнан голосованием (мирный).
    pushLog(state, 'nomination_cast', { actorSeat: c1!.seat, targetSeats: [c2!.seat] }, { round: 1 });
    pushLog(
      state,
      'player_speech',
      { seat: c3!.seat, kind: 'accuse_suspicious', targetSeat: c2!.seat },
      { round: 1 },
    );
    pushLog(state, 'player_eliminated', { seat: c2!.seat, cause: 'vote', roundNo: 1 }, { round: 1 });

    // Круг 2: m2 защитил m1 (defend_ally), c1 выставил m1, c3 обвинил m1; m1 изгнан (мафия).
    pushLog(
      state,
      'player_speech',
      { seat: m2!.seat, kind: 'defend_ally', targetSeat: m1!.seat },
      { round: 2 },
    );
    pushLog(state, 'nomination_cast', { actorSeat: c1!.seat, targetSeats: [m1!.seat] }, { round: 2 });
    pushLog(
      state,
      'player_speech',
      { seat: c3!.seat, kind: 'accuse_suspicious', targetSeat: m1!.seat },
      { round: 2 },
    );
    pushLog(state, 'player_eliminated', { seat: m1!.seat, cause: 'vote', roundNo: 2 }, { round: 2 });

    // Круг 3: ночью убит c4; значимы действия в день накануне (круг 2).
    pushLog(state, 'nomination_cast', { actorSeat: c1!.seat, targetSeats: [c4!.seat] }, { round: 2 });
    pushLog(
      state,
      'player_speech',
      { seat: c3!.seat, kind: 'accuse_suspicious', targetSeat: c4!.seat },
      { round: 2 },
    );
    // Выставление m2 против c4 было в круг 1, а не накануне ночи — не учитывается.
    pushLog(state, 'nomination_cast', { actorSeat: m2!.seat, targetSeats: [c4!.seat] }, { round: 1 });
    pushLog(state, 'player_eliminated', { seat: c4!.seat, cause: 'night', roundNo: 3 }, { round: 3 });

    const scores = suspicionScores(state);
    // Без публичного раскрытия роли нельзя использовать истинную сторону выбывшего.
    for (const player of [c1!, c3!, m2!, m1!]) {
      expect(scores.get(player.seat)).toBe(baseline.get(player.seat));
    }
  });

  it('матрица подозрений: вскрытия, поддержка и скрытые события (Б-27)', () => {
    const state = game({ n: 8, composition: COMP_8 });
    const baseline = suspicionScores(state);
    const [c1, c2] = rolePlayers(state, 'civilian');
    const [m1, m2] = rolePlayers(state, 'mafia');
    const sheriff = rolePlayer(state, 'sheriff');
    const doctor = rolePlayer(state, 'doctor');

    // Настоящий шериф нашёл m1 (мафия): шерифу доверие −3, m1 +4.
    pushLog(
      state,
      'player_speech',
      { seat: sheriff.seat, kind: 'sheriff_found_mafia', targetSeat: m1!.seat },
      { round: 1 },
    );
    // c1 поддержал настоящего шерифа после находки мафии → −2.
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, kind: 'support_sheriff', targetSeat: sheriff.seat },
      { round: 1 },
    );
    // m2 ложно вскрылся шерифом → +4; c2 поддержал лже-шерифа → +2.
    pushLog(
      state,
      'player_speech',
      { seat: m2!.seat, kind: 'sheriff_found_mafia', targetSeat: c2!.seat },
      { round: 1 },
    );
    pushLog(
      state,
      'player_speech',
      { seat: c2!.seat, kind: 'support_sheriff', targetSeat: m2!.seat },
      { round: 1 },
    );
    // Настоящий доктор вскрылся → −2; m1 ложно вскрылся доктором → +4.
    pushLog(
      state,
      'player_speech',
      { seat: doctor.seat, kind: 'doctor_reveal', targetSeat: null },
      { round: 1 },
    );
    pushLog(
      state,
      'player_speech',
      { seat: m1!.seat, kind: 'doctor_reveal', targetSeat: null },
      { round: 1 },
    );
    // Скрытая реплика (не 'all') не учитывается.
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, kind: 'sheriff_found_mafia', targetSeat: m1!.seat },
      { round: 1, visibility: 'player:p1' },
    );

    const scores = suspicionScores(state);
    expect(scores.get(m1!.seat)!).toBeGreaterThan(baseline.get(m1!.seat)!);
    expect(scores.get(c2!.seat)!).toBeGreaterThan(baseline.get(c2!.seat)!);
    for (const player of [sheriff, c1!, m2!, doctor]) {
      expect(scores.get(player.seat)).toBe(baseline.get(player.seat));
    }
  });

  it('мирные боты обвиняют и выставляют самого подозрительного по матрице (Б-24, Б-28)', async () => {
    // Arrange: mafia[0] вчера выставил victim, ночью victim убит → mafia[0] подозрителен.
    const state = nightThenDay();
    const [mafia1] = rolePlayers(state, 'mafia');
    const [, victim] = rolePlayers(state, 'civilian');
    for (const player of state.players) {
      player.isBot = true;
    }
    rolePlayer(state, 'sheriff').isBot = false;
    pushLog(
      state,
      'nomination_cast',
      { actorSeat: mafia1!.seat, targetSeats: [victim!.seat] },
      { round: 0 },
    );
    pushLog(state, 'player_eliminated', { seat: victim!.seat, cause: 'night', roundNo: 1 }, { round: 1 });
    const before = suspicionScores(state).get(mafia1!.seat)!;
    pushLog(state, 'player_speech', { seat: rolePlayer(state, 'sheriff').seat,
      kind: 'sheriff_found_mafia', targetSeat: mafia1!.seat });
    expect(suspicionScores(state).get(mafia1!.seat)!).toBeGreaterThan(before);
    const { bot, recorded } = serviceFor(state, { speechDelayMinMs: 5, speechDelayMaxMs: 10 });

    // Act
    bot.kick('room-1');
    await sleep(150);

    // Assert: первое обвинение горожанина — против подозрительного по матрице,
    // и тот же подозреваемый у бота в выставлении.
    const townieAccusations = recorded.speeches.filter((speech) => {
      const actor = state.players.find((player) => player.id === speech.actorId)!;
      return (
        speech.kind === 'accuse_suspicious' &&
        (actor.role === 'civilian' || actor.role === 'doctor')
      );
    });
    expect(townieAccusations.length).toBeGreaterThan(0);
    const first = townieAccusations[0]!;
    expect(first.targetSeat).toBe(mafia1!.seat);
    const nomination = recorded.nominations.find((item) => item.actorId === first.actorId);
    expect(nomination?.targetSeats).toEqual([mafia1!.seat]);
  });

  it('мафия учитывает публичное обвинение при голосовании', async () => {
    let state = nightThenDay();
    const [target] = rolePlayers(state, 'civilian');
    const sheriff = rolePlayer(state, 'sheriff');
    pushLog(state, 'player_speech', { seat: sheriff.seat, kind: 'sheriff_found_mafia', targetSeat: target!.seat });
    state = next(state);
    for (const p of state.players) p.isBot = true;
    const { bot, recorded } = serviceFor(state);
    bot.kick('room-1');
    await sleep(60);
    const mafiaVotes = recorded.votes.filter((v) => isMafiaRole(state.players.find((p) => p.id === v.actorId)!.role));
    expect(mafiaVotes.length).toBeGreaterThan(0);
    expect(mafiaVotes.every((v) => v.targetSeat === target!.seat)).toBe(true);
  });

  it('шериф и дон сначала проверяют ещё не проверенных игроков', async () => {
    for (const role of ['sheriff', 'don'] as const) {
      let state = game({ n: 9, composition: COMP_DON });
      state = advanceTo(state, role === 'sheriff' ? 'sheriff_check' : 'don_check');
      const actor = rolePlayer(state, role);
      const target = state.players.find((p) => p.role === 'civilian')!;
      pushLog(state, role === 'sheriff' ? 'sheriff_check' : 'don_check',
        { actorSeat: actor.seat, targetSeat: target.seat, answer: 'civilian' }, { visibility: 'host' });
      setBots(state, [role]);
      const { bot, recorded } = serviceFor(state);
      bot.kick('room-1');
      await sleep(320);
      expect(recorded.shots).toHaveLength(1);
      expect(recorded.shots[0]!.actorId).toBe(actor.id);
      expect(recorded.shots[0]!.targetSeat).not.toBe(target.seat);
      expect(recorded.shots[0]!.targetSeat).not.toBe(actor.seat);
    }
  });

  it('доктор и мафия учитывают публичное вскрытие шерифа при выборе цели', async () => {
    let doctorState = advanceTo(game({ n: 8, composition: COMP_8 }), 'doctor_heal');
    const sheriff = rolePlayer(doctorState, 'sheriff');
    pushLog(doctorState, 'player_speech', { seat: sheriff.seat, kind: 'sheriff_reveal' });
    setBots(doctorState, ['doctor']);
    const doctorBot = serviceFor(doctorState);
    doctorBot.bot.kick('room-1');
    await sleep(320);
    expect(doctorBot.recorded.shots[0]?.targetSeat).toBe(sheriff.seat);
    let shotState = advanceTo(game({ n: 8, composition: COMP_8 }), 'mafia_shot');
    const claimed = rolePlayer(shotState, 'sheriff');
    pushLog(shotState, 'player_speech', { seat: claimed.seat, kind: 'sheriff_reveal' });
    setBots(shotState, ['mafia']);
    const mafiaBot = serviceFor(shotState);
    mafiaBot.bot.kick('room-1');
    await sleep(320);
    expect(mafiaBot.recorded.shots.length).toBeGreaterThan(0);
    expect(mafiaBot.recorded.shots.every((s) => s.targetSeat === claimed.seat)).toBe(true);
  });
});

describe('BotService: осмысленная игра мафии (Б-29…Б-33)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(
    state: GameState,
    options: { speechDelayMinMs?: number; speechDelayMaxMs?: number } = {},
  ) {
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: options.speechDelayMinMs ?? 1_000,
      speechDelayMaxMs: options.speechDelayMaxMs ?? 3_000,
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded };
  }

  it('контр-шериф: мафия ложно вскрывается шерифом и «проверяет» обвинённого союзника (Б-29)', async () => {
    // Arrange: настоящий шериф публично назвал mafia1 мафией (реплика уже в журнале).
    const state = nightThenDay();
    const [mafia1, mafia2] = rolePlayers(state, 'mafia');
    const sheriff = rolePlayer(state, 'sheriff');
    pushLog(state, 'player_speech', {
      seat: sheriff.seat,
      kind: 'sheriff_found_mafia',
      targetSeat: mafia1!.seat,
    });
    for (const player of state.players) {
      player.isBot = true;
    }
    sheriff.isBot = false; // чтобы бот-шериф не объявлял проверку повторно
    const { bot, recorded } = serviceFor(state, { speechDelayMinMs: 5, speechDelayMaxMs: 10 });

    // Act
    bot.kick('room-1');
    await sleep(250);

    // Assert: один бот-мафия (не сам обвинённый) ложно вскрылся шерифом и
    // «проверил» союзника как мирного (P26 + число + P28).
    const claims = recorded.speeches.filter(
      (speech) => speech.kind === 'sheriff_found_civilian',
    );
    expect(claims).toHaveLength(1);
    const claim = claims[0]!;
    expect(claim.targetSeat).toBe(mafia1!.seat);
    expect(claim.actorId).toBe(mafia2!.id);
    expect(claim.phraseIds).toEqual(['P26', `n${String(mafia1!.seat).padStart(2, '0')}`, 'P28']);
    expect(claim.text).toBe(`Я шериф. Ночью я проверил игрока ${mafia1!.seat} — он мирный.`);

    // Повторный тик не создаёт второго контр-шерифа (один раз за партию).
    bot.kick('room-1');
    await sleep(120);
    expect(
      recorded.speeches.filter((speech) => speech.kind === 'sheriff_found_civilian'),
    ).toHaveLength(1);
  });

  it('защита своих при голосовании: мафия консолидируется против горожанина под давлением (Б-30)', async () => {
    // Arrange: кандидаты — мафия и двое горожан; двое горожан выставили c1,
    // один горожанин выставил мафию (недостаточно для «сдачи» по Б-31).
    let state = nightThenDay();
    const [mafia1, mafia2] = rolePlayers(state, 'mafia');
    const [c1, c2, c3] = rolePlayers(state, 'civilian');
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state.vote!.candidates = [mafia1!.id, c1!.id, c2!.id];
    pushLog(
      state,
      'nomination_cast',
      { roundNo: state.round, actorSeat: c1!.seat, targetSeats: [mafia1!.seat] },
      { round: state.round },
    );
    pushLog(
      state,
      'nomination_cast',
      { roundNo: state.round, actorSeat: c2!.seat, targetSeats: [c1!.seat] },
      { round: state.round },
    );
    pushLog(
      state,
      'nomination_cast',
      { roundNo: state.round, actorSeat: c3!.seat, targetSeats: [c1!.seat] },
      { round: state.round },
    );
    for (const player of state.players) {
      player.isBot = true;
    }
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(60);

    // Assert: вся мафия голосует против горожанина с наибольшим давлением (c1).
    const mafiaVotes = recorded.votes.filter((vote) => {
      const actor = state.players.find((player) => player.id === vote.actorId)!;
      return isMafiaRole(actor.role);
    });
    expect(mafiaVotes).toHaveLength(2);
    for (const vote of mafiaVotes) {
      expect(vote.targetSeat).toBe(c1!.seat);
      expect(vote.targetSeat).not.toBe(mafia1!.seat);
      expect(vote.targetSeat).not.toBe(mafia2!.seat);
    }
  });

  it('сдача слабого союзника: мафия не защищает обречённого, а обвиняет и выставляет его (Б-31)', async () => {
    // Arrange: двое горожан выставили mafia1 — он обречён (Б-31).
    let state = nightThenDay();
    const [mafia1, mafia2] = rolePlayers(state, 'mafia');
    const [c1, c2] = rolePlayers(state, 'civilian');
    for (const player of state.players) {
      player.isBot = true;
    }
    rolePlayer(state, 'sheriff').isBot = false;
    state = applyOk(state, { type: 'nominate', actorId: c1!.id, targetSeats: [mafia1!.seat] });
    state = applyOk(state, { type: 'nominate', actorId: c2!.id, targetSeats: [mafia1!.seat] });
    const { bot, recorded } = serviceFor(state, { speechDelayMinMs: 5, speechDelayMaxMs: 10 });

    // Act
    bot.kick('room-1');
    await sleep(250);

    // Assert: обречённого союзника не защищают.
    const defended = recorded.speeches.filter(
      (speech) => speech.kind === 'defend_ally' && speech.targetSeat === mafia1!.seat,
    );
    expect(defended).toHaveLength(0);
    // Другой бот-мафия обвиняет его и выставляет на голосование.
    const accusation = recorded.speeches.find((speech) => {
      const actor = state.players.find((player) => player.id === speech.actorId);
      return (
        speech.kind === 'accuse_suspicious' &&
        actor !== undefined &&
        isMafiaRole(actor.role)
      );
    });
    expect(accusation).toBeDefined();
    expect(accusation!.actorId).toBe(mafia2!.id);
    expect(accusation!.targetSeat).toBe(mafia1!.seat);
    const nomination = recorded.nominations.find((item) => item.actorId === mafia2!.id);
    expect(nomination?.targetSeats).toEqual([mafia1!.seat]);
  });

  it('мафия стреляет в самого опасного: раскрывшийся доктор важнее лидера повестки (Б-32)', async () => {
    // Arrange: c1 обвинил мафию в прошедшем дне (угроза 2+1), доктор раскрылся (2+5).
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'mafia_shot');
    const [c1] = rolePlayers(state, 'civilian');
    const [mafia1] = rolePlayers(state, 'mafia');
    const doctor = rolePlayer(state, 'doctor');
    const agendaRound = state.round - 1;
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, kind: 'accuse_suspicious', targetSeat: mafia1!.seat },
      { round: agendaRound },
    );
    pushLog(
      state,
      'player_speech',
      { seat: doctor.seat, kind: 'doctor_reveal', targetSeat: null },
      { round: agendaRound },
    );
    setBots(state, ['mafia']);
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(30);

    // Assert
    expect(recorded.shots.length).toBeGreaterThan(0);
    for (const shot of recorded.shots) {
      expect(shot.targetSeat).toBe(doctor.seat);
    }
  });

  it('мафия учитывает публичное вскрытие доктора при выборе цели', async () => {
    // Arrange: настоящий шериф назвал c4 мирным, затем убит этой ночью; c1 — лидер
    // повестки (обвинил мафию в прошедшем дне).
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'mafia_shot');
    const [c1, , , c4] = rolePlayers(state, 'civilian');
    const [mafia1] = rolePlayers(state, 'mafia');
    const sheriff = rolePlayer(state, 'sheriff');
    const agendaRound = state.round - 1;
    pushLog(
      state,
      'player_speech',
      { seat: sheriff.seat, kind: 'sheriff_found_civilian', targetSeat: c4!.seat },
      { round: agendaRound },
    );
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, kind: 'accuse_suspicious', targetSeat: mafia1!.seat },
      { round: agendaRound },
    );
    pushLog(state, 'player_speech', { seat: c4!.seat, kind: 'doctor_reveal' });
    sheriff.alive = false; // шериф раскрылся днём и убит этой ночью — на выстреле его нет
    setBots(state, ['mafia']);
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(30);

    // Assert: угроза c4 (2 за доверие + 2 за проверку шерифа) выше угрозы c1 (2+1).
    expect(recorded.shots.length).toBeGreaterThan(0);
    for (const shot of recorded.shots) {
      expect(shot.targetSeat).toBe(c4!.seat);
    }
  });

  it('выбор дона: наименьшая оценка матрицы, при равенстве — активность в повестке (Б-33)', () => {
    const scores = new Map<number, number>([
      [1, 0],
      [2, 0],
      [3, -4],
    ]);
    const activity = new Map<number, number>([
      [1, 3],
      [2, 0],
      [3, 0],
    ]);
    // Оценка матрицы важнее активности: seat 3 довереннее.
    expect(pickDonTarget([1, 2, 3], scores, activity, 'salt')).toBe(3);
    // При равной оценке выбирается самый активный в повестке.
    expect(pickDonTarget([1, 2], scores, activity, 'salt')).toBe(1);
  });

  it('при равных оценках дон предпочитает активного игрока', () => {
    expect(pickDonTarget([1, 2], new Map([[1, 0], [2, 0]]), new Map([[1, 0], [2, 3]]), 'test')).toBe(2);
    expect(pickDonTarget([1, 2], new Map([[1, -1], [2, 0]]), new Map([[1, 0], [2, 3]]), 'test')).toBe(1);
  });
});

describe('BotService: осмысленный доктор и шериф (Б-34…Б-36)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(
    state: GameState,
    options: { speechDelayMinMs?: number; speechDelayMaxMs?: number } = {},
  ) {
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: options.speechDelayMinMs ?? 1_000,
      speechDelayMaxMs: options.speechDelayMaxMs ?? 3_000,
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded };
  }

  /** Состояние ночи 2 (после дня 1 и пустого голосования), круглая фаза. */
  function nightTwo(phase: Phase): GameState {
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'day');
    state = next(state); // vote
    state = applyOk(state, { type: 'close_vote' });
    state = advanceTo(next(state), phase);
    return state;
  }

  it('доктор-бот лечит публично вскрывшегося доктора, если шериф не раскрыт (Б-34)', async () => {
    // Arrange: ночь, шериф не раскрыт, доктор вскрылся днём/ранее.
    const state = advanceTo(game({ n: 8, composition: COMP_8 }), 'doctor_heal');
    const doctor = rolePlayer(state, 'doctor');
    pushLog(state, 'player_speech', {
      actorId: doctor.id,
      seat: doctor.seat,
      kind: 'doctor_reveal',
      targetSeat: null,
    });
    setBots(state, ['doctor']);
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(320);

    // Assert: лечит себя, а не «самого доверенного» по матрице.
    expect(recorded.shots).toEqual([
      { actorId: doctor.id, targetSeat: doctor.seat, phaseId: state.phaseId },
    ]);
  });

  it('доктор учитывает публичное вскрытие при лечении', async () => {
    // Arrange: ночь 2; шериф назвал c4 мирным и погиб, c1 — лидер повестки.
    const state = nightTwo('doctor_heal');
    expect(state.round).toBe(2);
    const sheriff = rolePlayer(state, 'sheriff');
    const [c1, , , c4] = rolePlayers(state, 'civilian');
    const [mafia] = rolePlayers(state, 'mafia');
    pushLog(
      state,
      'player_speech',
      { seat: sheriff.seat, actorId: sheriff.id, kind: 'sheriff_found_civilian', targetSeat: c4!.seat },
      { round: 1 },
    );
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, actorId: c1!.id, kind: 'accuse_suspicious', targetSeat: mafia!.seat },
      { round: 1 },
    );
    pushLog(state, 'player_speech', { seat: c4!.seat, kind: 'sheriff_reveal' });
    sheriff.alive = false; // шериф погиб; его проверка осталась в журнале
    setBots(state, ['doctor']);
    const doctor = rolePlayer(state, 'doctor');
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(320);

    // Assert: угроза c4 (−score +2 за проверку шерифа +2 за мирного) выше c1 (+1 за повестку).
    expect(recorded.shots).toEqual([
      { actorId: doctor.id, targetSeat: c4!.seat, phaseId: state.phaseId },
    ]);
  });

  it('доктор-бот лечит лидера повестки прошедшего дня при равной матрице (Б-34)', async () => {
    // Arrange: ночь 2; c1 обвинил мафию в прошедшем дне, матрица не изменилась.
    const state = nightTwo('doctor_heal');
    expect(state.round).toBe(2);
    const [c1] = rolePlayers(state, 'civilian');
    const [mafia] = rolePlayers(state, 'mafia');
    pushLog(
      state,
      'player_speech',
      { seat: c1!.seat, actorId: c1!.id, kind: 'accuse_suspicious', targetSeat: mafia!.seat },
      { round: 1 },
    );
    expect(suspicionScores(state).get(c1!.seat)).toBeCloseTo(Math.log(state.composition.mafia / (state.players.length - state.composition.mafia)));
    setBots(state, ['doctor']);
    const doctor = rolePlayer(state, 'doctor');
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(320);

    // Assert
    expect(recorded.shots).toEqual([
      { actorId: doctor.id, targetSeat: c1!.seat, phaseId: state.phaseId },
    ]);
  });

  it('доктор учитывает публичное вскрытие и запрет повторного лечения', async () => {
    const state = advanceTo(game({ n: 8, composition: COMP_8 }), 'doctor_heal');
    const sheriff = rolePlayer(state, 'sheriff');
    const doctor = rolePlayer(state, 'doctor');
    pushLog(state, 'player_speech', { seat: sheriff.seat, kind: 'sheriff_reveal' });
    state.doctorLastTargetId = sheriff.id;
    state.doctorLastRound = state.round - 1;
    setBots(state, ['doctor']);
    const { bot, recorded } = serviceFor(state);
    bot.kick('room-1');
    await sleep(320);
    expect(recorded.shots).toHaveLength(1);
    expect(recorded.shots[0]?.actorId).toBe(doctor.id);
    expect(recorded.shots[0]?.targetSeat).not.toBe(sheriff.seat);
  });

  it('шериф не повторяет известную проверку из-за публичного давления', async () => {
    const state = nightTwo('sheriff_check');
    const sheriff = rolePlayer(state, 'sheriff');
    const target = rolePlayer(state, 'civilian');
    pushLog(state, 'sheriff_check', { actorSeat: sheriff.seat, targetSeat: target.seat, answer: 'civilian' }, { visibility: 'host' });
    pushLog(state, 'nomination_cast', { actorSeat: sheriff.seat, targetSeats: [target.seat] });
    setBots(state, ['sheriff']);
    const { bot, recorded } = serviceFor(state);
    bot.kick('room-1');
    await sleep(320);
    expect(recorded.shots).toHaveLength(1);
    expect(recorded.shots[0]?.targetSeat).not.toBe(target.seat);
    expect(recorded.shots[0]?.targetSeat).not.toBe(sheriff.seat);
  });

  it('раскрывшийся шериф объявляет новые мирные проверки сразу, без угрозы (Б-36)', async () => {
    // Arrange: ночь 1, шериф проверил мирного и уже вскрывался ранее.
    let state = game({ n: 8, composition: COMP_8 });
    state = advanceTo(state, 'sheriff_check');
    const sheriff = rolePlayer(state, 'sheriff');
    const civilian = rolePlayer(state, 'civilian');
    state = applyOk(state, {
      type: 'sheriff_check',
      actorId: sheriff.id,
      targetSeat: civilian.seat,
    });
    state = advanceTo(next(state), 'day');
    pushLog(state, 'player_speech', {
      actorId: sheriff.id,
      seat: sheriff.seat,
      kind: 'sheriff_reveal',
      targetSeat: null,
    });
    setBots(state, ['sheriff']);
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(50);

    // Assert
    expect(recorded.speeches).toHaveLength(1);
    expect(recorded.speeches[0]).toMatchObject({
      actorId: sheriff.id,
      kind: 'sheriff_found_civilian',
      targetSeat: civilian.seat,
    });
  });
});

describe('BotService: голосование и переголосование (Б-37…Б-39)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function serviceFor(state: GameState) {
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: 1_000,
      speechDelayMaxMs: 3_000,
      speechVariant: 'classic',
      silence: 'never',
    });
    disposables.push(bot);
    return { bot, recorded: fake.recorded };
  }

  it('последнее слово изгнанного шерифа: часть мирных меняет голос на его находку (Б-37)', async () => {
    // Arrange: шериф изгнан в первом бюллетене и в последнем слове назвал mafia1.
    // Идентификатор партии выбран так, чтобы часть ботов верила шерифу, а часть — нет.
    let state = nightThenDay();
    state.gameId = 'game-1';
    const sheriff = rolePlayer(state, 'sheriff');
    const [mafia1] = rolePlayers(state, 'mafia');
    const [c1, c2, c3, c4] = rolePlayers(state, 'civilian');
    const doctor = rolePlayer(state, 'doctor');
    // c4 ложно вскрывается доктором, c2 его поддерживает — у c2 оценка матрицы выше
    // находки шерифа, поэтому без последнего слова город консолидировался бы на c2.
    pushLog(state, 'player_speech', {
      actorId: c4!.id,
      seat: c4!.seat,
      nick: c4!.nick,
      kind: 'doctor_reveal',
      targetSeat: null,
      text: 'Я доктор.',
      phraseIds: ['P30'],
    });
    for (let index = 0; index < 3; index += 1) {
      pushLog(state, 'player_speech', {
        actorId: c2!.id,
        seat: c2!.seat,
        nick: c2!.nick,
        kind: 'support_doctor',
        targetSeat: c4!.seat,
        text: 'Я верю, что он доктор.',
        phraseIds: ['P46'],
      });
    }
    const beforeReport = suspicionScores(state).get(mafia1!.seat)!;
    expect(suspicionScores(state).get(c2!.seat)).toBeCloseTo(beforeReport);
    sheriff.alive = false;
    sheriff.eliminatedAtRound = state.round;
    sheriff.eliminatedCause = 'vote';
    pushLog(state, 'player_eliminated', {
      seat: sheriff.seat,
      cause: 'vote',
      roundNo: state.round,
    });
    pushLog(
      state,
      'player_speech',
      {
        actorId: sheriff.id,
        seat: sheriff.seat,
        nick: sheriff.nick,
        kind: 'sheriff_found_mafia',
        targetSeat: mafia1!.seat,
        text: `Я шериф. Ночью я проверил игрока ${mafia1!.seat} — он мафия.`,
        phraseIds: ['P26', `n${String(mafia1!.seat).padStart(2, '0')}`, 'P27'],
      },
      { round: state.round, phase: 'last_word' },
    );
    expect(suspicionScores(state).get(mafia1!.seat)!).toBeGreaterThan(beforeReport);
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state.vote!.ballotNo = 2;
    state.vote!.doubleExile = true;
    state.vote!.candidates = null;
    const bots = [c1!, c2!, c3!, c4!, doctor];
    const botIds = new Set(bots.map((player) => player.id));
    for (const player of state.players) {
      player.isBot = botIds.has(player.id);
    }
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(60);

    expect(recorded.votes).toHaveLength(5);
    expect(recorded.votes.some((v) => v.targetSeat === mafia1!.seat)).toBe(true);
    for (const vote of recorded.votes) {
      const actor = state.players.find((p) => p.id === vote.actorId)!;
      expect(vote.targetSeat).not.toBe(actor.seat);
    }
  });

  it('последнее слово изгнанного доктора: часть мирных меняет голос на его обвинителей (Б-37)', async () => {
    // Arrange: доктор изгнан в первом бюллетене; c1 выставлял и обвинял его.
    // c4 ложно вскрывается доктором, c2 его поддерживает — у c2 выше оценка матрицы.
    let state = nightThenDay();
    const doctor = rolePlayer(state, 'doctor');
    const [c1, c2, c3, c4] = rolePlayers(state, 'civilian');
    pushLog(state, 'nomination_cast', {
      actorSeat: c1!.seat,
      targetSeats: [doctor.seat],
      roundNo: state.round,
    });
    pushLog(state, 'player_speech', {
      actorId: c1!.id,
      seat: c1!.seat,
      nick: c1!.nick,
      kind: 'accuse_suspicious',
      targetSeat: doctor.seat,
      text: `Я подозреваю игрока ${doctor.seat}.`,
      phraseIds: ['P41', `n${String(doctor.seat).padStart(2, '0')}`, 'P42'],
    });
    pushLog(state, 'player_speech', {
      actorId: c4!.id,
      seat: c4!.seat,
      nick: c4!.nick,
      kind: 'doctor_reveal',
      targetSeat: null,
      text: 'Я доктор.',
      phraseIds: ['P30'],
    });
    for (let index = 0; index < 3; index += 1) {
      pushLog(state, 'player_speech', {
        actorId: c2!.id,
        seat: c2!.seat,
        nick: c2!.nick,
        kind: 'support_doctor',
        targetSeat: c4!.seat,
        text: 'Я верю, что он доктор.',
        phraseIds: ['P46'],
      });
    }
    doctor.alive = false;
    doctor.eliminatedAtRound = state.round;
    doctor.eliminatedCause = 'vote';
    pushLog(state, 'player_eliminated', {
      seat: doctor.seat,
      cause: 'vote',
      roundNo: state.round,
    });
    pushLog(
      state,
      'player_speech',
      {
        actorId: doctor.id,
        seat: doctor.seat,
        nick: doctor.nick,
        kind: 'doctor_reveal',
        targetSeat: null,
        text: 'Я доктор.',
        phraseIds: ['P30'],
      },
      { round: state.round, phase: 'last_word' },
    );
    expect(suspicionScores(state).get(c1!.seat)).toBeCloseTo(suspicionScores(state).get(c2!.seat)!);
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state.vote!.ballotNo = 2;
    state.vote!.doubleExile = true;
    state.vote!.candidates = null;
    const bots = [c1!, c2!, c3!, c4!];
    const botIds = new Set(bots.map((player) => player.id));
    for (const player of state.players) {
      player.isBot = botIds.has(player.id);
    }
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(60);

    expect(recorded.votes).toHaveLength(4);
    for (const vote of recorded.votes) {
      const actor = state.players.find((p) => p.id === vote.actorId)!;
      expect(vote.targetSeat).not.toBe(actor.seat);
      expect(vote.targetSeat === null || state.players.some((p) => p.alive && p.seat === vote.targetSeat)).toBe(true);
    }
  });

  it('переголосование: городские боты консолидируются вокруг одного лидера (Б-38)', async () => {
    // Arrange: переголосование между двумя равными лидерами без раскрытых ролей.
    let state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const doctor = rolePlayer(state, 'doctor');
    const [c1, c2, c3, c4] = rolePlayers(state, 'civilian');
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state.vote!.candidates = [c1!.id, c2!.id];
    state.vote!.isRevote = true;
    const bots = [sheriff, doctor, c3!, c4!];
    const botIds = new Set(bots.map((player) => player.id));
    for (const player of state.players) {
      player.isBot = botIds.has(player.id);
    }
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(60);

    // Assert: все городские боты голосуют за одного и того же лидера по общему hash.
    const leader =
      hash(`${state.gameId}:${state.round}:revote-leader:${c1!.seat}`) <
      hash(`${state.gameId}:${state.round}:revote-leader:${c2!.seat}`)
        ? c1!.seat
        : c2!.seat;
    expect(recorded.votes).toHaveLength(4);
    for (const vote of recorded.votes) {
      expect(vote.targetSeat).toBe(leader);
      expect(vote.abstain).toBe(false);
    }
  });

  it('двойное изгнание: город консолидируется, а мафия давит на горожанина с публичным давлением (Б-39)', async () => {
    // Arrange: первый бюллетень двойного изгнания, кандидаты — двое горожан;
    // c3 выставил c2, поэтому у c2 публичное давление.
    let state = nightThenDay();
    const [mafia1, mafia2] = rolePlayers(state, 'mafia');
    const sheriff = rolePlayer(state, 'sheriff');
    const doctor = rolePlayer(state, 'doctor');
    const [c1, c2, c3, c4] = rolePlayers(state, 'civilian');
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state.vote!.doubleExile = true;
    state.vote!.ballotNo = 1;
    state.vote!.isRevote = false;
    state.vote!.candidates = [c1!.id, c2!.id];
    pushLog(state, 'nomination_cast', {
      actorSeat: c3!.seat,
      targetSeats: [c2!.seat],
      roundNo: state.round,
    });
    const bots = [mafia1!, mafia2!, sheriff, doctor, c3!, c4!];
    const botIds = new Set(bots.map((player) => player.id));
    for (const player of state.players) {
      player.isBot = botIds.has(player.id);
    }
    const { bot, recorded } = serviceFor(state);

    // Act
    bot.kick('room-1');
    await sleep(60);

    expect(recorded.votes).toHaveLength(6);
    const cityVotes = recorded.votes.filter((v) => {
      const role = state.players.find((p) => p.id === v.actorId)!.role;
      return role === 'civilian' || role === 'doctor';
    });
    expect(new Set(cityVotes.map((v) => v.targetSeat)).size).toBe(1);
    for (const vote of recorded.votes) {
      expect([c1!.seat, c2!.seat]).toContain(vote.targetSeat);
    }
  });
});

describe('BotService: человекоподобность (v0.16, Б-40…Б-45)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
    vi.useRealTimers();
  });

  const ALT_KINDS: SpeechKind[] = [
    'sheriff_found_mafia',
    'sheriff_found_civilian',
    'sheriff_reveal',
    'doctor_reveal',
    'lie_doctor',
    'lie_sheriff',
    'lie_civilian',
    'claim_civilian',
    'morning_killed_news',
    'morning_lucky',
    'morning_quiet',
    'accuse_suspicious',
    'defend_ally',
    'support_sheriff',
    'support_doctor',
  ];

  it('варианты формулировок: alt покрывает все P47–P66 и сохраняет смысл и номер игрока (Б-41)', () => {
    const ids = new Set<string>();
    for (const kind of ALT_KINDS) {
      const altScript = speechScript(kind, 4, 'alt');
      for (const id of altScript.phraseIds) {
        if (/^P\d+$/.test(id)) {
          ids.add(id);
        }
      }
      // Цель-номер есть там же, где и в классическом варианте.
      const classic = speechScript(kind, 4, 'classic');
      expect(altScript.phraseIds.includes('n04')).toBe(classic.phraseIds.includes('n04'));
      expect(altScript.text.length).toBeGreaterThan(0);
    }
    // P48 («Кроме того, я проверил игрока») есть только в отчёте из двух проверок.
    ids.add(sheriffReportScript([
      { targetSeat: 3, answer: 'mafia' },
      { targetSeat: 5, answer: 'civilian' },
    ], 'alt').phraseIds[3]!);
    expect([...ids].sort()).toEqual(
      Array.from({ length: 20 }, (_, index) => `P${47 + index}`),
    );
    expect(speechScript('accuse_suspicious', 4, 'alt')).toEqual({
      text: 'Мне не нравится игрок 4. По-моему, он мафия.',
      phraseIds: ['P61', 'n04', 'P62'],
    });
    expect(speechScript('claim_civilian', null, 'alt')).toEqual({
      text: 'Я простой мирный житель.',
      phraseIds: ['P56'],
    });
    expect(speechScript('sheriff_reveal', null, 'alt')).toEqual({
      text: 'Я шериф этого города.',
      phraseIds: ['P51'],
    });
  });

  it('отчёт шерифа в альтернативной формулировке: P47/P48 + число + P49/P50 (Б-41)', () => {
    const report = sheriffReportScript(
      [
        { targetSeat: 3, answer: 'mafia' },
        { targetSeat: 5, answer: 'civilian' },
      ],
      'alt',
    );
    expect(report.kind).toBe('sheriff_found_mafia');
    expect(report.targetSeat).toBe(3);
    expect(report.text).toBe(
      'Я шериф. Этой ночью я проверил игрока 3 — он мафия. Кроме того, я проверил игрока 5 — он мирный.',
    );
    expect(report.phraseIds).toEqual(['P47', 'n03', 'P49', 'P48', 'n05', 'P50']);
    const peaceful = sheriffReportScript([{ targetSeat: 5, answer: 'civilian' }], 'alt');
    expect(peaceful.text).toBe('Я шериф. Этой ночью я проверил игрока 5 — он мирный.');
    expect(peaceful.phraseIds).toEqual(['P47', 'n05', 'P50']);
  });

  it('альтернативные формулировки доходят до журнала реплик при speechVariant=alt (Б-41)', async () => {
    // Arrange: день с ночной жертвой, все кроме шерифа — боты.
    const state = nightThenDay();
    for (const player of state.players) {
      player.isBot = player.role !== 'sheriff';
    }
    state.log.push({
      type: 'morning_result',
      visibility: 'all',
      round: state.round,
      payload: { killedSeat: 5, healed: false },
    } as unknown as (typeof state.log)[number]);
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
      speechVariant: 'alt',
      silence: 'never',
    });
    disposables.push(bot);

    // Act
    bot.kick('room-1');
    await sleep(150);

    // Assert
    const news = fake.recorded.speeches.find((s) => s.kind === 'morning_killed_news');
    expect(news).toBeDefined();
    expect(news).toMatchObject({
      text: 'Этой ночью убили игрока 5. Жаль, он был мирным жителем.',
      phraseIds: ['P57', 'n05', 'P58'],
    });
    for (const speech of fake.recorded.speeches) {
      expect(speech.phraseIds.some((id) => /^P(2[6-9]|3\d|4[0-6])$/.test(id))).toBe(false);
    }
  });

  it('диапазон задержки реплики 2–5 с сужается профилем: новичок медленнее, агрессор быстрее (Б-40, Б-45)', () => {
    expect(speechDelayRange('analyst', 2_000, 5_000)).toEqual({ min: 2_000, max: 5_000 });
    expect(speechDelayRange('novice', 2_000, 5_000)).toEqual({ min: 3_500, max: 5_000 });
    expect(speechDelayRange('aggressor', 2_000, 5_000)).toEqual({ min: 2_000, max: 3_500 });
    expect(speechDelayRange('novice', 100, 100)).toEqual({ min: 100, max: 100 });
    // Нечётная ширина диапазона не теряет середину.
    expect(speechDelayRange('novice', 0, 3)).toEqual({ min: 2, max: 3 });
    expect(speechDelayRange('aggressor', 0, 3)).toEqual({ min: 0, max: 1 });
  });

  it('по умолчанию первая реплика бота ждёт от 2 до 5 секунд (Б-40)', () => {
    vi.useFakeTimers();
    // Arrange: день без объявлений шерифа; все кроме шерифа — боты.
    const state = nightThenDay();
    for (const player of state.players) {
      player.isBot = player.role !== 'sheriff';
    }
    state.log.push({
      type: 'morning_result',
      visibility: 'all',
      round: state.round,
      payload: { killedSeat: 5, healed: false },
    } as unknown as (typeof state.log)[number]);
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, { speechVariant: 'classic', silence: 'never' });
    disposables.push(bot);

    // Act: 1999 мс — рано; ещё 3001 мс — реплика обязана прозвучать.
    bot.kick('room-1');
    vi.advanceTimersByTime(1_999);
    expect(fake.recorded.speeches).toHaveLength(0);
    vi.advanceTimersByTime(3_001);
    expect(fake.recorded.speeches.length).toBeGreaterThan(0);
  });

  it('профиль задаёт задержку: новичок говорит на 1.5 с позже агрессора (Б-40, Б-45)', () => {
    function firstSpeechDelay(profile: BotProfile): number {
      vi.useFakeTimers();
      const state = nightThenDay();
      for (const player of state.players) {
        player.isBot = player.role !== 'sheriff';
        if (player.isBot) {
          player.botProfile = profile;
        }
      }
      state.log.push({
        type: 'morning_result',
        visibility: 'all',
        round: state.round,
        payload: { killedSeat: null, healed: true },
      } as unknown as (typeof state.log)[number]);
      const fake = fakeGame(state);
      const bot = new BotService(fake.service, {
        dayAnnounceDelayMs: 10,
        voteDelayMs: 10,
        speechVariant: 'classic',
        silence: 'never',
      });
      bot.kick('room-1');
      let elapsed = 0;
      while (fake.recorded.speeches.length === 0 && elapsed < 5_100) {
        vi.advanceTimersByTime(1);
        elapsed += 1;
      }
      bot.dispose();
      vi.useRealTimers();
      return elapsed;
    }

    expect(botProfileOf({})).toBe('analyst');
    const aggressor = firstSpeechDelay('aggressor');
    const novice = firstSpeechDelay('novice');
    const analyst = firstSpeechDelay('analyst');
    expect(aggressor).toBeGreaterThanOrEqual(2_000);
    expect(aggressor).toBeLessThanOrEqual(3_500);
    expect(novice).toBeGreaterThanOrEqual(3_500);
    expect(novice).toBeLessThanOrEqual(5_000);
    expect(analyst).toBeGreaterThanOrEqual(2_000);
    expect(analyst).toBeLessThanOrEqual(5_000);
    // Половины диапазона 2000–5000 имеют одинаковую ширину 1500 мс.
    expect(novice - aggressor).toBe(1_500);
  });

  it('очередь реплик: следующая начинается только после окончания озвучки предыдущей (Б-42)', () => {
    vi.useFakeTimers();
    // Arrange
    const state = nightThenDay();
    for (const player of state.players) {
      player.isBot = player.role !== 'sheriff';
    }
    state.log.push({
      type: 'morning_result',
      visibility: 'all',
      round: state.round,
      payload: { killedSeat: 5, healed: false },
    } as unknown as (typeof state.log)[number]);
    const fake = fakeGame(state);
    const SPEECH_MS = 400;
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
      speechVariant: 'classic',
      silence: 'never',
      speechDurationMs: (ids) => ids.length * SPEECH_MS,
    });
    disposables.push(bot);
    const spokenAt: number[] = [];
    let spokenCount = 0;
    const rawSpeak = (fake.service as unknown as {
      speak: (...args: unknown[]) => void;
    }).speak.bind(fake.service);
    (fake.service as unknown as { speak: (...args: unknown[]) => void }).speak = (
      ...args: unknown[]
    ) => {
      rawSpeak(...args);
      spokenCount += 1;
    };

    // Act: одна реплика за раз; следующая — после длительности озвучки + задержки.
    bot.kick('room-1');
    let elapsed = 0;
    while (elapsed < 8_000 && spokenAt.length < 4) {
      vi.advanceTimersByTime(1);
      elapsed += 1;
      if (spokenCount > spokenAt.length) {
        spokenAt.push(elapsed);
      }
    }

    // Assert: первая реплика — новость (3 фразы = 1200 мс), старт через 5–10 мс.
    expect(spokenAt.length).toBeGreaterThanOrEqual(2);
    expect(spokenAt[0]).toBeGreaterThanOrEqual(5);
    expect(spokenAt[0]).toBeLessThanOrEqual(10);
    // Вторая начинается не раньше, чем через 1200 мс озвучки + 5 мс задержки.
    expect(spokenAt[1]! - spokenAt[0]!).toBeGreaterThanOrEqual(3 * SPEECH_MS + 5);
    // Следующие реплики — не раньше длительности предыдущей (минимум 1 фраза = 400 мс).
    for (let index = 2; index < spokenAt.length; index += 1) {
      expect(spokenAt[index]! - spokenAt[index - 1]!).toBeGreaterThanOrEqual(
        SPEECH_MS + 5,
      );
    }
  });

  it('правило «иногда молчит»: не трогает ролевые реплики и зависит от профиля (Б-43)', () => {
    const state = nightThenDay();
    const speaker = rolePlayer(state, 'civilian');
    expect(BOT_SILENCE_PERCENT).toEqual({ novice: 25, analyst: 10, aggressor: 5 });
    expect(shouldBotStaySilent(state, speaker, 'sheriff_found_mafia', 3)).toBe(false);
    expect(shouldBotStaySilent(state, speaker, 'sheriff_reveal', null)).toBe(false);
    expect(shouldBotStaySilent(state, speaker, 'doctor_reveal', null)).toBe(false);
    expect(shouldBotStaySilent(state, speaker, 'lie_doctor', null)).toBe(false);
    expect(shouldBotStaySilent(state, speaker, 'claim_civilian', null)).toBe(false);

    let novice = 0;
    let analyst = 0;
    let aggressor = 0;
    for (let index = 0; index < 1_000; index += 1) {
      const sample: GameState = { ...state, gameId: `game-${index}` };
      const candidate = sample.players.find((player) => player.id === speaker.id)!;
      candidate.botProfile = 'novice';
      if (shouldBotStaySilent(sample, candidate, 'morning_quiet', null)) {
        novice += 1;
      }
      candidate.botProfile = 'analyst';
      if (shouldBotStaySilent(sample, candidate, 'morning_quiet', null)) {
        analyst += 1;
      }
      candidate.botProfile = 'aggressor';
      if (shouldBotStaySilent(sample, candidate, 'morning_quiet', null)) {
        aggressor += 1;
      }
    }
    expect(novice).toBeGreaterThan(analyst);
    expect(analyst).toBeGreaterThan(aggressor);
    expect(novice).toBeGreaterThan(150);
    expect(novice).toBeLessThan(350);
  });

  it('«иногда молчит»: запланированная реплика пропускается, очередь идёт дальше (Б-43)', () => {
    vi.useFakeTimers();
    function run(gameId: string, silence: 'auto' | 'never') {
      const state = nightThenDay();
      state.gameId = gameId;
      for (const player of state.players) {
        player.isBot = player.role !== 'sheriff';
      }
      state.log.push({
        type: 'morning_result',
        visibility: 'all',
        round: state.round,
        payload: { killedSeat: null, healed: true },
      } as unknown as (typeof state.log)[number]);
      const fake = fakeGame(state);
      const bot = new BotService(fake.service, {
        now: () => 1_000,
        dayAnnounceDelayMs: 10,
        voteDelayMs: 10,
        waitMarginMs: 5_000,
        speechDelayMinMs: 5,
        speechDelayMaxMs: 10,
        speechVariant: 'classic',
        silence,
      });
      bot.kick('room-1');
      vi.advanceTimersByTime(2_000);
      bot.dispose();
      return fake.recorded.speeches;
    }

    // Ищем партию, где «аналитик» пропускает утреннюю реакцию, но говорит обвинения.
    let skipped: { auto: ReturnType<typeof run>; base: ReturnType<typeof run> } | null = null;
    for (let index = 0; index < 200 && skipped === null; index += 1) {
      const gameId = `game-silence-${index}`;
      const base = run(gameId, 'never');
      if (!base.some((speech) => speech.kind === 'morning_quiet')) {
        continue;
      }
      const auto = run(gameId, 'auto');
      if (!auto.some((speech) => speech.kind === 'morning_quiet')) {
        skipped = { auto, base };
      }
    }
    expect(skipped).not.toBeNull();
    // Утренняя реакция пропущена, остальные прозвучавшие реплики — из того же плана.
    expect(skipped!.auto.every((speech) => speech.kind !== 'morning_quiet')).toBe(true);
    expect(skipped!.auto.length).toBeLessThan(skipped!.base.length);
    expect(
      skipped!.auto.every((speech) =>
        skipped!.base.some(
          (item) =>
            item.actorId === speech.actorId &&
            item.kind === speech.kind &&
            item.targetSeat === speech.targetSeat,
        ),
      ),
    ).toBe(true);
  });

  it('отчёт шерифа в альтернативной формулировке не объявляется повторно (Б-36, Б-41)', async () => {
    // Arrange: день, шериф-бот; обе проверки (мафия и мирный) уже объявлены
    // в альтернативной формулировке P47/P48 + nNN + P49/P50.
    const state = nightThenDay();
    const sheriff = rolePlayer(state, 'sheriff');
    const mafia = rolePlayer(state, 'mafia');
    const civilian = rolePlayer(state, 'civilian');
    pushLog(
      state,
      'sheriff_check',
      { actorId: sheriff.id, targetSeat: civilian.seat, answer: 'civilian' },
      { visibility: 'private', phase: 'sheriff_check' },
    );
    pushLog(
      state,
      'player_speech',
      {
        actorId: sheriff.id,
        seat: sheriff.seat,
        kind: 'sheriff_found_mafia',
        targetSeat: mafia.seat,
        text: 'Я шериф. Этой ночью я проверил игрока 3 — он мафия. Кроме того, я проверил игрока 5 — он мирный.',
        phraseIds: [
          'P47',
          `n${String(mafia.seat).padStart(2, '0')}`,
          'P49',
          'P48',
          `n${String(civilian.seat).padStart(2, '0')}`,
          'P50',
        ],
        at: 1_000,
      },
    );
    sheriff.isBot = true;
    const fake = fakeGame(state);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
      speechDelayMinMs: 5,
      speechDelayMaxMs: 10,
      speechVariant: 'alt',
      silence: 'never',
    });
    disposables.push(bot);

    // Act
    bot.kick('room-1');
    await sleep(100);

    // Assert: необъявленных проверок нет — доклада шерифа о проверках не будет
    // (утренняя реакция как обычного бота допустима).
    const reports = fake.recorded.speeches.filter(
      (speech) =>
        speech.actorId === sheriff.id &&
        (speech.kind === 'sheriff_found_mafia' ||
          speech.kind === 'sheriff_found_civilian' ||
          speech.kind === 'sheriff_reveal'),
    );
    expect(reports).toEqual([]);
  });
});

describe('BotService: подсказки ведущему в режиме host (v0.17, Б-46…Б-48)', () => {
  const disposables: BotService[] = [];

  afterEach(() => {
    for (const bot of disposables.splice(0)) {
      bot.dispose();
    }
  });

  function hostMode(state: GameState): GameState {
    state.settings.votingMode = 'host';
    return state;
  }

  it('боты-мафия в host-режиме не стреляют сами, а советуют одну цель (Б-46, Б-47)', () => {
    const state = hostMode(game({ n: 8, composition: COMP_8 }));
    const shot = advanceTo(state, 'mafia_shot');
    setBots(shot, ['mafia', 'sheriff', 'doctor']);
    const { service, recorded } = fakeGame(shot);
    const bot = new BotService(service, { now: () => 1_000 });
    disposables.push(bot);

    bot.kick('room-1');

    expect(recorded.shots).toEqual([]);
    const recs = bot.recommendationsFor('room-1');
    const mafiaBots = shot.players.filter((player) => player.isBot && isMafiaRole(player.role));
    expect(recs).toHaveLength(mafiaBots.length);
    expect(recs.length).toBeGreaterThan(0);
    const target = recs[0]!.targetSeat;
    expect(target).not.toBeNull();
    for (const rec of recs) {
      expect(rec.action).toBe('shoot');
      expect(rec.targetSeat).toBe(target);
      expect(mafiaBots.some((player) => player.id === rec.playerId)).toBe(true);
      expect(rec.text).toBe(`${rec.nick} советует: стрелять в ${target}`);
    }
  });

  it('в app-режиме боты по-прежнему стреляют сами, советов нет (Б-46)', () => {
    const state = game({ n: 8, composition: COMP_8 });
    const shot = advanceTo(state, 'mafia_shot');
    setBots(shot, ['mafia', 'sheriff', 'doctor']);
    const { service, recorded } = fakeGame(shot);
    const bot = new BotService(service, { now: () => 1_000 });
    disposables.push(bot);

    bot.kick('room-1');

    expect(recorded.shots.length).toBe(2);
    expect(bot.recommendationsFor('room-1')).toEqual([]);
  });

  it('дон, шериф и доктор в host-режиме советуют проверить и лечить (Б-46, Б-47)', () => {
    const donState = hostMode(game({ n: 9, composition: COMP_DON }));
    const donPhase = advanceTo(donState, 'don_check');
    setBots(donPhase, ['don']);
    const donFake = fakeGame(donPhase);
    const donBot = new BotService(donFake.service, { now: () => 1_000 });
    disposables.push(donBot);
    donBot.kick('room-don');
    const donAdvice = donBot.recommendationsFor('room-don');
    const don = rolePlayer(donPhase, 'don');
    expect(donFake.recorded.shots).toEqual([]);
    expect(donAdvice).toHaveLength(1);
    expect(donAdvice[0]).toMatchObject({ playerId: don.id, action: 'check' });
    expect(donAdvice[0]!.targetSeat).not.toBeNull();
    expect(donAdvice[0]!.targetSeat).not.toBe(don.seat);
    expect(donAdvice[0]!.text).toBe(`${don.nick} советует: проверить ${donAdvice[0]!.targetSeat}`);

    const sheriffState = hostMode(game({ n: 8, composition: COMP_8 }));
    const sheriffPhase = advanceTo(sheriffState, 'sheriff_check');
    setBots(sheriffPhase, ['sheriff']);
    const sheriffFake = fakeGame(sheriffPhase);
    const sheriffBot = new BotService(sheriffFake.service, { now: () => 1_000 });
    disposables.push(sheriffBot);
    sheriffBot.kick('room-sheriff');
    const sheriffAdvice = sheriffBot.recommendationsFor('room-sheriff');
    const sheriff = rolePlayer(sheriffPhase, 'sheriff');
    expect(sheriffFake.recorded.shots).toEqual([]);
    expect(sheriffAdvice).toHaveLength(1);
    expect(sheriffAdvice[0]!.targetSeat).not.toBe(sheriff.seat);
    expect(sheriffAdvice[0]!.text).toMatch(
      new RegExp(`^${sheriff.nick} советует: проверить \\d+$`),
    );

    const doctorState = hostMode(game({ n: 8, composition: COMP_8 }));
    const doctorPhase = advanceTo(doctorState, 'doctor_heal');
    setBots(doctorPhase, ['doctor']);
    const doctorFake = fakeGame(doctorPhase);
    const doctorBot = new BotService(doctorFake.service, { now: () => 1_000 });
    disposables.push(doctorBot);
    doctorBot.kick('room-doctor');
    const doctorAdvice = doctorBot.recommendationsFor('room-doctor');
    const doctor = rolePlayer(doctorPhase, 'doctor');
    expect(doctorFake.recorded.shots).toEqual([]);
    expect(doctorAdvice).toHaveLength(1);
    expect(doctorAdvice[0]!.targetSeat).not.toBeNull();
    const aliveSeats = doctorPhase.players.filter((player) => player.alive).map((player) => player.seat);
    expect(aliveSeats).toContain(doctorAdvice[0]!.targetSeat);
    expect(doctorAdvice[0]!.text).toBe(
      `${doctor.nick} советует: лечить ${doctorAdvice[0]!.targetSeat}`,
    );
  });

  it('совет мафии учитывает ход человека-мафии, а сделавший ход актор пропадает из советов (Б-46)', () => {
    const state = hostMode(game({ n: 8, composition: COMP_8 }));
    const shot = advanceTo(state, 'mafia_shot');
    const mafiaPlayers = shot.players.filter((player) => player.role === 'mafia');
    const human = mafiaPlayers[0]!;
    const botPlayer = mafiaPlayers[1]!;
    for (const player of shot.players) {
      player.isBot = player.id === botPlayer.id;
    }
    const pending = new Map<string, number | null>();
    const { service, recorded } = fakeGame(shot, pending);
    const bot = new BotService(service, { now: () => 1_000 });
    disposables.push(bot);

    bot.kick('room-1');
    const base = bot.recommendationsFor('room-1');
    expect(base).toHaveLength(1);
    expect(base[0]!.playerId).toBe(botPlayer.id);

    const alive = shot.players.filter((player) => player.alive);
    const humanTarget = alive.find(
      (player) => player.seat !== human.seat && player.seat !== base[0]!.targetSeat,
    )!.seat;
    pending.set(human.id, humanTarget);
    bot.kick('room-1');
    expect(recorded.shots).toEqual([]);
    expect(bot.recommendationsFor('room-1')[0]!.targetSeat).toBe(humanTarget);

    pending.set(botPlayer.id, humanTarget);
    bot.kick('room-1');
    expect(bot.recommendationsFor('room-1')).toEqual([]);
    expect(recorded.shots).toEqual([]);
  });
});
