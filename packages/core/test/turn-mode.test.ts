import { describe, expect, it } from 'vitest';
import {
  CHAT_PHRASES,
  chatPhraseById,
  chatPhraseText,
  createGame,
  applyCommand,
  type Command,
  type GameState,
  type Settings,
} from '../src/index.js';

function game(n = 5, settings: Partial<Settings> = {}): GameState {
  return createGame({
    players: Array.from({ length: n }, (_, index) => ({
      id: `p${index + 1}`,
      nick: `Игрок ${index + 1}`,
    })),
    settings: { turnMode: true, votingMode: 'app', ...settings },
    seed: 5,
  });
}

function ok(state: GameState, command: Command): { state: GameState; events: GameState['log'] } {
  const result = applyCommand(state, command);
  if (result.error) {
    throw new Error(`${command.type}: ${result.error.code} ${result.error.message}`);
  }
  return { state: result.state, events: result.events };
}

function toGreeting(state: GameState, now = 1_000): GameState {
  return ok(state, { type: 'next', now }).state;
}

function toDay(state: GameState): GameState {
  let current = state;
  for (let step = 0; step < 20; step += 1) {
    if (current.phase === 'day') {
      return current;
    }
    current = ok(current, { type: 'next' }).state;
  }
  throw new Error('не дошли до дня');
}

describe('Этап 1.3: знакомство по очереди (Д-1…Д-3)', () => {
  it('создаёт очередь знакомства с таймером на первого игрока', () => {
    const state = toGreeting(game(), 5_000);
    expect(state.phase).toBe('greeting');
    expect(state.greeting).toMatchObject({ mode: 'intro', speakerIndex: 0 });
    expect(state.greeting?.speakers).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(state.deadlineAt).toBe(5_000 + 30_000);
    expect(state.log.at(-1)).toMatchObject({ type: 'greeting_turn', payload: { speakerSeat: 1 } });
  });

  it('«Передать ход» ведёт по очереди, затем включает «Общее обсуждение»', () => {
    let state = toGreeting(game());
    for (let index = 1; index < 5; index += 1) {
      state = ok(state, { type: 'greeting_next', now: 2_000 }).state;
      expect(state.greeting?.speakerIndex).toBe(index);
      expect(state.log.at(-1)).toMatchObject({
        type: 'greeting_turn',
        payload: { speakerSeat: index + 1, mode: 'intro' },
      });
    }
    // Все выступили: кнопка меняется на «Общее обсуждение».
    state = ok(state, { type: 'greeting_next', now: 3_000 }).state;
    expect(state.greeting?.mode).toBe('ready');
    expect(state.deadlineAt).toBeNull();
    // В режиме ready реплики ещё не начинаются.
    const blocked = applyCommand(state, {
      type: 'speech',
      actorId: 'p1',
      kind: 'chat_other',
      targetSeat: null,
      text: 'Привет',
      phraseIds: [],
      now: 3_100,
    });
    expect(blocked.error?.code).toBe('E_NOT_YOUR_TURN');
    // «Общее обсуждение» — переходим в discussion.
    state = ok(state, { type: 'greeting_next', now: 3_200 }).state;
    expect(state.greeting?.mode).toBe('discussion');
    // В обсуждении говорить может любой живой.
    const speech = applyCommand(state, {
      type: 'speech',
      actorId: 'p3',
      kind: 'greeting_suspicion',
      targetSeat: 2,
      text: 'Подозреваю игрока 2',
      phraseIds: ['P41', 'n02', 'P42'],
      now: 3_300,
    });
    expect(speech.error).toBeUndefined();
    expect(speech.events[0]).toMatchObject({ type: 'player_speech' });
    // Повторное «Общее обсуждение» уже недоступно.
    const again = applyCommand(state, { type: 'greeting_next', now: 3_400 });
    expect(again.error?.code).toBe('E_STATE_INVALID');
  });

  it('«Начать первую ночь» доступна на любом шаге знакомства', () => {
    let state = toGreeting(game());
    state = ok(state, { type: 'next', now: 2_000 }).state;
    expect(state.phase).toBe('night_intro');
    expect(state.round).toBe(1);
    expect(state.greeting).toBeNull();
  });

  it('по истечении времени представление переходит следующему, после последнего — ready', () => {
    let state = toGreeting(game(), 0);
    for (let index = 1; index < 5; index += 1) {
      const deadline = state.deadlineAt!;
      state = ok(state, { type: 'phase_timeout', now: deadline }).state;
      expect(state.greeting?.speakerIndex).toBe(index);
    }
    const lastDeadline = state.deadlineAt!;
    state = ok(state, { type: 'phase_timeout', now: lastDeadline }).state;
    expect(state.greeting?.mode).toBe('ready');
    expect(state.deadlineAt).toBeNull();
  });

  it('в представлении говорить может только текущий игрок', () => {
    const state = toGreeting(game());
    const foreign = applyCommand(state, {
      type: 'speech',
      actorId: 'p2',
      kind: 'chat_other',
      targetSeat: null,
      text: 'Я не по очереди',
      phraseIds: [],
      now: 1_100,
    });
    expect(foreign.error?.code).toBe('E_FORBIDDEN');
    const own = applyCommand(state, {
      type: 'speech',
      actorId: 'p1',
      kind: 'greeting_intro',
      targetSeat: null,
      text: 'Привет! Я игрок №1',
      phraseIds: ['P14a', 'n01'],
      now: 1_200,
    });
    expect(own.error).toBeUndefined();
  });
});

describe('Этап 1.3: день по очереди (Д-5…Д-7)', () => {
  it('выставлять кандидатов может любой живой в любой момент; «Следующий» идёт по живым', () => {
    let state = toDay(game());
    expect(state.dayTurn?.speakers).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(state.log.at(-1)).toMatchObject({
      type: 'day_turn',
      payload: { speakerSeat: 1, isLast: false },
    });
    // Этап 1.3.1: выставлять можно не только на своём ходу.
    const foreign = applyCommand(state, { type: 'nominate', actorId: 'p3', targetSeats: [2] });
    expect(foreign.error).toBeUndefined();
    state = ok(state, { type: 'nominate', actorId: 'p1', targetSeats: [2] }).state;
    state = ok(state, { type: 'day_next' }).state;
    expect(state.dayTurn?.speakerIndex).toBe(1);
    expect(state.log.at(-1)).toMatchObject({
      type: 'day_turn',
      payload: { speakerSeat: 2, isLast: false },
    });
    state = ok(state, { type: 'nominate', actorId: 'p2', targetSeats: [3] }).state;
    state = ok(state, { type: 'day_next' }).state;
    state = ok(state, { type: 'day_next' }).state;
    state = ok(state, { type: 'day_next' }).state;
    expect(state.dayTurn?.speakerIndex).toBe(4);
    expect(state.log.at(-1)).toMatchObject({
      type: 'day_turn',
      payload: { speakerSeat: 5, isLast: true },
    });
    // После последнего живого — игра сама переходит к оправданиям выставленных.
    const afterLast = ok(state, { type: 'day_next' });
    expect(afterLast.state.phase).toBe('defense');
    expect(afterLast.state.dayTurn).toBeNull();
    expect(afterLast.state.defense?.candidates.sort()).toEqual(['p2', 'p3']);
  });

  it('днём фразы чата может писать любой живой игрок в любой момент', () => {
    let state = toDay(game());
    state = ok(state, {
      type: 'speech',
      actorId: 'p1',
      kind: 'chat_accuse',
      targetSeat: 2,
      text: 'Я думаю, что игрок №2 — мафия.',
      phraseIds: [],
      now: 10,
    }).state;
    state = ok(state, {
      type: 'speech',
      actorId: 'p1',
      kind: 'chat_accuse',
      targetSeat: 3,
      text: 'И игрок №3 тоже подозрителен.',
      phraseIds: [],
      now: 20,
    }).state;
    // Этап 1.3.1: фразу чата может сказать и не текущий говорящий.
    const foreignChat = applyCommand(state, {
      type: 'speech',
      actorId: 'p2',
      kind: 'chat_doubt',
      targetSeat: null,
      text: 'Пока не уверен',
      phraseIds: [],
      now: 30,
    });
    expect(foreignChat.error).toBeUndefined();
    // Ролевые реплики (не chat_*) по-прежнему только на своём ходу.
    const foreignRole = applyCommand(state, {
      type: 'speech',
      actorId: 'p2',
      kind: 'accuse_suspicious',
      targetSeat: 1,
      text: 'Я подозреваю игрока №1.',
      phraseIds: [],
      now: 40,
    });
    expect(foreignRole.error?.code).toBe('E_NOT_YOUR_TURN');
  });

  it('без turnMode день работает по-старому: очередь не создаётся', () => {
    const state = toDay(game(5, { turnMode: false }));
    expect(state.dayTurn).toBeNull();
    const foreign = applyCommand(state, { type: 'nominate', actorId: 'p3', targetSeats: [2] });
    expect(foreign.error).toBeUndefined();
  });
});

describe('Этап 1.3: каталог фраз чата комнаты (Д-8, Д-9)', () => {
  it('содержит все пять категорий и общеигровые фразы без игрока', () => {
    const categories = new Set(CHAT_PHRASES.map((phrase) => phrase.category));
    expect([...categories].sort()).toEqual(['analytical', 'assertive', 'defensive', 'doubtful', 'other']);
    expect(CHAT_PHRASES.some((phrase) => phrase.target === 'none')).toBe(true);
    expect(CHAT_PHRASES.some((phrase) => phrase.target === 'required')).toBe(true);
  });

  it('подставляет номер игрока и знает ролевые заявления', () => {
    const accusatory = chatPhraseById('an_suspicious')!;
    expect(chatPhraseText(accusatory, 6)).toBe(
      'Я думаю, что игрок №6 — мафия: он ведёт себя подозрительно.',
    );
    expect(chatPhraseById('a_claim_sheriff')?.kind).toBe('sheriff_reveal');
    expect(chatPhraseById('a_claim_doctor')?.kind).toBe('doctor_reveal');
    expect(chatPhraseById('a_sheriff_mafia')?.kind).toBe('sheriff_found_mafia');
    expect(chatPhraseById('unknown')).toBeNull();
  });
});
