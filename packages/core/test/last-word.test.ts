import { describe, expect, it } from 'vitest';
import {
  advanceTo,
  applyOk,
  applyRaw,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  next,
  seatOfId,
  startVotingGame,
} from './helpers';
import type { GameState } from '../src/index';

function cast(state: GameState, voterId: string, targetId: string | null): GameState {
  return applyOk(state, {
    type: 'cast_vote',
    actorId: voterId,
    targetSeat: targetId === null ? null : seatOfId(state, targetId),
    abstain: targetId === null,
  });
}

/** Партия 8 игроков: днём изгоняется первый мирный (город ещё не победил). */
function gameAfterExile(now = 1_000): { state: GameState; victimId: string } {
  let state = startVotingGame({ n: 8 });
  const [victim, rival] = idsByRole(state, 'civilian');
  const mafia = idsByRole(state, 'mafia');
  const sheriffId = idByRole(state, 'sheriff');
  const doctorId = idByRole(state, 'doctor');
  state = cast(state, mafia[0]!, victim!);
  state = cast(state, mafia[1]!, victim!);
  state = cast(state, sheriffId, victim!);
  state = cast(state, doctorId, rival!);
  state = applyOk(state, { type: 'close_vote', now });
  return { state, victimId: victim! };
}

describe('Последнее слово и реплики ботов', () => {
  it('после изгнания голосованием начинается last_word на 30 секунд', () => {
    // Act
    const { state, victimId } = gameAfterExile();

    // Assert
    expect(state.phase).toBe('last_word');
    expect(state.lastWord).toEqual({ playerId: victimId, ballotNo: 1, doubleExile: false });
    expect(state.deadlineAt).toBe(31_000);
    expect(state.phaseId).toBe(`${state.gameId}:${state.round}:last_word:1`);
    const event = eventsOfType(state, 'last_word')[0];
    expect(event?.payload).toMatchObject({
      seat: seatOfId(state, victimId),
      ballotNo: 1,
      doubleExile: false,
    });
    expect(eventsOfType(state, 'phase_changed').at(-1)?.payload.phase).toBe('last_word');
  });

  it('после последнего слова начинается ночь следующего раунда', () => {
    // Arrange
    const { state } = gameAfterExile();

    // Act
    const nextState = next(state);

    // Assert
    expect(nextState.phase).toBe('night_intro');
    expect(nextState.round).toBe(2);
    expect(nextState.lastWord).toBeNull();
  });

  it('таймер последнего слова 30 с завершает фазу; ранний таймаут отклоняется', () => {
    // Arrange
    const startedAt = 5_000_000;
    const { state } = gameAfterExile(startedAt);
    expect(state.deadlineAt).toBe(startedAt + 30_000);

    // Act
    const early = applyRaw(state, { type: 'phase_timeout', now: startedAt + 29_999 });
    expect(early.error?.code).toBe('E_STATE_INVALID');

    const after = applyOk(state, { type: 'phase_timeout', now: startedAt + 30_000 });

    // Assert
    expect(after.phase).toBe('night_intro');
    expect(after.round).toBe(2);
    expect(after.lastWord).toBeNull();
  });

  it('в последнем слове говорит только изгнанный, повтор того же вида отклоняется', () => {
    // Arrange
    const { state, victimId } = gameAfterExile();
    const other = idByRole(state, 'mafia');

    // Act: говорит не изгнанный
    const foreign = applyRaw(state, {
      type: 'speech',
      actorId: other,
      kind: 'lie_civilian',
      targetSeat: null,
      text: 'Я ошибся. Я обычный мирный житель.',
      phraseIds: ['P33'],
    });
    expect(foreign.error?.code).toBe('E_FORBIDDEN');

    // Act: изгнанный произносит реплику
    const spoken = applyOk(state, {
      type: 'speech',
      actorId: victimId,
      kind: 'lie_civilian',
      targetSeat: null,
      text: 'Я ошибся. Я обычный мирный житель.',
      phraseIds: ['P33'],
      now: 123,
    });
    const event = eventsOfType(spoken, 'player_speech')[0];
    expect(event?.payload).toMatchObject({
      actorId: victimId,
      seat: seatOfId(state, victimId),
      kind: 'lie_civilian',
      targetSeat: null,
      text: 'Я ошибся. Я обычный мирный житель.',
      phraseIds: ['P33'],
      at: 123,
    });

    // Act: тот же вид в той же фазе повторно
    const repeated = applyRaw(spoken, {
      type: 'speech',
      actorId: victimId,
      kind: 'lie_civilian',
      targetSeat: null,
      text: 'Я ошибся. Я обычный мирный житель.',
      phraseIds: ['P33'],
    });
    expect(repeated.error?.code).toBe('E_ALREADY_ACTED');
  });

  it('реплика о проверке шерифа требует цель', () => {
    // Arrange
    const { state, victimId } = gameAfterExile();

    // Act
    const noTarget = applyRaw(state, {
      type: 'speech',
      actorId: victimId,
      kind: 'sheriff_found_mafia',
      targetSeat: null,
      text: 'Я шериф. Ночью я проверил игрока 3 — он мафия.',
      phraseIds: ['P26', '3', 'P27'],
    });
    expect(noTarget.error?.code).toBe('E_TARGET_INVALID');

    const withTarget = applyOk(state, {
      type: 'speech',
      actorId: victimId,
      kind: 'sheriff_found_mafia',
      targetSeat: 3,
      text: 'Я шериф. Ночью я проверил игрока 3 — он мафия.',
      phraseIds: ['P26', '3', 'P27'],
    });
    expect(eventsOfType(withTarget, 'player_speech')[0]?.payload.targetSeat).toBe(3);
  });

  it('днём говорят только живые, ночью реплики запрещены', () => {
    // Arrange
    let state = advanceTo(newGame({ n: 8, settings: { votingMode: 'app' } }), 'day');
    const alive = idByRole(state, 'civilian');
    const deadId = 'p-dead';

    // Act: живой в день
    const ok = applyOk(state, {
      type: 'speech',
      actorId: alive,
      kind: 'doctor_reveal',
      targetSeat: null,
      text: 'Я доктор.',
      phraseIds: ['P30'],
    });
    expect(eventsOfType(ok, 'player_speech')).toHaveLength(1);

    // Ночью — нельзя: день без изгнания → следующая ночь
    let nightState = next(ok);
    nightState = applyOk(nightState, { type: 'close_vote' });
    nightState = advanceTo(next(nightState), 'mafia_shot');
    const atNight = applyRaw(nightState, {
      type: 'speech',
      actorId: alive,
      kind: 'sheriff_reveal',
      targetSeat: null,
      text: 'Я шериф.',
      phraseIds: ['P29'],
    });
    expect(atNight.error?.code).toBe('E_NOT_YOUR_TURN');

    // Неизвестный игрок
    const unknown = applyRaw(state, {
      type: 'speech',
      actorId: deadId,
      kind: 'doctor_reveal',
      targetSeat: null,
      text: 'Я доктор.',
      phraseIds: ['P30'],
    });
    expect(unknown.error?.code).toBe('E_FORBIDDEN');
  });

  it('победа определяется до последнего слова: если изгнание заканчивает партию, last_word нет', () => {
    // Arrange: на 5 игроков один мафия; изгоняем его — город победил
    let state = startVotingGame({ n: 5 });
    const mafiaId = idByRole(state, 'mafia');
    for (const player of state.players) {
      if (player.id !== mafiaId) {
        state = cast(state, player.id, mafiaId);
      }
    }

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('city');
    expect(state.lastWord).toBeNull();
    expect(eventsOfType(state, 'last_word')).toHaveLength(0);
  });

  it('двойное изгнание: после последнего слова первого тура начинается второе голосование', () => {
    // Arrange: первое равенство → речи → переголосование → снова равенство → двойное изгнание в следующем туре
    let state = startVotingGame({ n: 8 });
    const [left, right] = idsByRole(state, 'civilian');
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    state = cast(state, mafia[0]!, left!);
    state = cast(state, sheriffId, left!);
    state = cast(state, mafia[1]!, right!);
    state = cast(state, doctorId, right!);
    state = applyOk(state, { type: 'close_vote' });
    state = next(state);
    state = next(state);
    state = cast(state, left!, right!);
    state = cast(state, right!, left!);
    state = applyOk(state, { type: 'close_vote' });
    state = next(state);
    state = advanceTo(state, 'vote');
    expect(state.vote).toMatchObject({ doubleExile: true, ballotNo: 1 });

    // Изгоняем одного голосом (не равенство)
    const [victim, voter] = state.players;
    state = cast(state, voter!.id, victim!.id);
    state = applyOk(state, { type: 'close_vote' });
    expect(state.phase).toBe('last_word');
    expect(state.lastWord).toMatchObject({ playerId: victim!.id, doubleExile: true, ballotNo: 1 });

    // Act: последнее слово завершено
    state = next(state);

    // Assert: не ночь, а второе голосование двойного изгнания
    expect(state.phase).toBe('vote');
    expect(state.vote).toMatchObject({ doubleExile: true, ballotNo: 2, closed: false });
  });

  it('abort завершает партию и сбрасывает последнее слово', () => {
    // Arrange
    const { state } = gameAfterExile();

    // Act
    const aborted = applyOk(state, { type: 'abort' });

    // Assert
    expect(aborted.phase).toBe('finished');
    expect(aborted.winner).toBe('aborted');
    expect(aborted.lastWord).toBeNull();
    expect(aborted.deadlineAt).toBeNull();
    expect(eventsOfType(aborted, 'game_aborted')[0]?.payload).toMatchObject({ reason: 'host_aborted' });
  });
});
