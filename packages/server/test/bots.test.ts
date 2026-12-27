import { afterEach, describe, expect, it } from 'vitest';
import { applyCommand, createGame, isMafiaRole } from '@mafia/core';
import type {
  Command,
  Composition,
  GameState,
  Phase,
  Settings,
  SpeechKind,
} from '@mafia/core';
import { BotService, sheriffReportScript, speechScript } from '../src/game/bot-service.js';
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

  function serviceFor(state: GameState, pending?: Map<string, number | null>) {
    const fake = fakeGame(state, pending);
    const bot = new BotService(fake.service, {
      now: () => 1_000,
      dayAnnounceDelayMs: 10,
      voteDelayMs: 10,
      waitMarginMs: 5_000,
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

  it('шериф-бот объявляет днём и мирную проверку, а повторно её не повторяет', async () => {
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
    const { bot, recorded } = serviceFor(state);

    // Act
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
    const mafiaTarget = mafiaVotes[0]!.targetSeat;
    const mafiaTargetPlayer = day.players.find((p) => p.seat === mafiaTarget)!;
    expect(isMafiaRole(mafiaTargetPlayer.role)).toBe(false);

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
    // Горожане, поверившие раскрывшемуся шерифу, выставляют его цель
    const civilians = rolePlayers(state, 'civilian');
    const believers = civilians.filter(
      (civilian) => hash(`${state.gameId}:${state.round}:${civilian.id}:believe`) % 100 < 80,
    );
    for (const civilian of believers) {
      expect(
        recorded.nominations.find((item) => item.actorId === civilian.id)?.targetSeats,
      ).toEqual([mafia.seat]);
    }
  });

  it('мирные боты голосуют за обвинённого шерифом с вероятностью 80%, иначе воздерживаются', async () => {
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

    // Assert: обычные горожане и доктор верят шерифу детерминированно на 80%
    const peaceful = day.players.filter(
      (player) => !isMafiaRole(player.role) && player.role !== 'sheriff',
    );
    for (const player of peaceful) {
      const vote = recorded.votes.find((item) => item.actorId === player.id)!;
      const believes = hash(`${day.gameId}:${day.round}:${player.id}:believe`) % 100 < 80;
      expect(vote.targetSeat).toBe(believes ? mafia.seat : null);
      expect(vote.abstain).toBe(!believes);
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
