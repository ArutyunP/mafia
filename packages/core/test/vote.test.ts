import { describe, expect, it } from 'vitest';
import {
  aliveSeats,
  advanceTo,
  applyOk,
  applyRaw,
  eventsOfType,
  idByRole,
  idsByRole,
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

describe('Голосование', () => {
  it('изгоняется строгий максимум голосов', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const [victim, rival] = idsByRole(state, 'civilian');
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    const other = idsByRole(state, 'civilian')[2]!;
    state = cast(state, mafia[0]!, victim!);
    state = cast(state, mafia[1]!, victim!);
    state = cast(state, sheriffId, victim!);
    state = cast(state, doctorId, rival!);
    state = cast(state, other, rival!);

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.vote?.result?.eliminatedId).toBe(victim);
    expect(state.vote?.result?.tallies).toEqual([
      { seat: seatOfId(state, victim!), count: 3 },
      { seat: seatOfId(state, rival!), count: 2 },
    ]);
    expect(state.players.find((player) => player.id === victim)?.alive).toBe(false);
    expect(eventsOfType(state, 'player_eliminated')[0]?.payload.cause).toBe('vote');
  });

  it('воздержание всех не изгоняет никого', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    for (const voterId of state.players.map((player) => player.id)) {
      state = cast(state, voterId, null);
    }

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.vote?.result?.eliminatedId).toBeNull();
    expect(state.vote?.result?.tie).toBe(false);
    expect(state.vote?.result?.tallies).toEqual([]);
    expect(state.players.every((player) => player.alive)).toBe(true);
  });

  it('двойной голос отклоняется, первый сохраняется', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const voterId = idsByRole(state, 'mafia')[0]!;
    const [first, second] = idsByRole(state, 'civilian');
    state = cast(state, voterId, first!);

    // Act
    const result = applyRaw(state, {
      type: 'cast_vote',
      actorId: voterId,
      targetSeat: seatOfId(state, second!),
    });

    // Assert
    expect(result.error?.code).toBe('E_ALREADY_VOTED');
    expect(result.state.vote?.votes).toHaveLength(1);
    expect(result.state.vote?.votes[0]?.targetId).toBe(first);
  });

  it('равенство запускает оправдательные речи, затем переголосование только среди лидеров', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const [left, right, outsider] = idsByRole(state, 'civilian');
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    state = cast(state, mafia[0]!, left!);
    state = cast(state, sheriffId, left!);
    state = cast(state, mafia[1]!, right!);
    state = cast(state, doctorId, right!);

    // Act
    state = applyOk(state, { type: 'close_vote' });
    const firstResult = state.vote?.result;

    // Assert: речи кандидатов, затем переголосование
    expect(firstResult?.tie).toBe(true);
    expect(firstResult?.revote).toBe(true);
    expect(firstResult?.eliminatedId).toBeNull();
    expect(state.phase).toBe('vote_speech');
    expect(state.voteSpeech).toMatchObject({
      speakerIndex: 0,
      roundNo: 2,
      ballotNo: 1,
      doubleExile: false,
    });
    expect(state.voteSpeech?.candidates).toEqual(
      expect.arrayContaining([left, right]),
    );
    expect(state.voteSpeech?.candidates).toHaveLength(2);
    expect(eventsOfType(state, 'vote_speech')).toHaveLength(1);
    // Во время речей голосовать нельзя
    const earlyAttempt = applyRaw(state, {
      type: 'cast_vote',
      actorId: outsider!,
      targetSeat: seatOfId(state, left!),
    });
    expect(earlyAttempt.error?.code).toBe('E_NOT_YOUR_TURN');

    // Первый кандидат выступил → слово второму
    state = next(state);
    expect(state.phase).toBe('vote_speech');
    expect(state.voteSpeech?.speakerIndex).toBe(1);
    expect(eventsOfType(state, 'vote_speech')).toHaveLength(2);

    // Второй выступил → переголосование среди тех же кандидатов
    state = next(state);
    expect(state.phase).toBe('vote');
    expect(state.voteSpeech).toBeNull();
    expect(state.vote?.roundNo).toBe(2);
    expect(state.vote?.candidates).toEqual(expect.arrayContaining([left, right]));
    expect(state.vote?.candidates).toHaveLength(2);

    const outsiderAttempt = applyRaw(state, {
      type: 'cast_vote',
      actorId: outsider!,
      targetSeat: seatOfId(state, left!),
    });
    expect(outsiderAttempt.error).toBeUndefined();
    // Целью переголосования может быть только кандидат
    const notCandidate = state.players.find(
      (player) => player.alive && !state.vote?.candidates?.includes(player.id),
    )!;
    const invalidTarget = applyRaw(state, {
      type: 'cast_vote',
      actorId: outsider!,
      targetSeat: notCandidate.seat,
    });
    expect(invalidTarget.error?.code).toBe('E_TARGET_INVALID');
  });

  it('повторное равенство в переголосовании — никто не изгнан, двойное изгнание в следующем туре', () => {
    // Arrange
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

    // Act
    state = cast(state, left!, right!);
    state = cast(state, right!, left!);
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.vote?.result?.tie).toBe(true);
    expect(state.vote?.result?.revote).toBe(false);
    expect(state.vote?.result?.eliminatedId).toBeNull();
    expect(eventsOfType(state, 'player_eliminated')).toHaveLength(0);
    expect(state.doubleExilePending).toBe(true);
    expect(eventsOfType(state, 'vote_result').at(-1)?.payload.doubleExileQueued).toBe(true);

    state = applyOk(state, { type: 'next' });
    expect(state.phase).toBe('night_intro');
    expect(state.round).toBe(2);
    state = advanceTo(state, 'vote');
    expect(state.vote).toMatchObject({ doubleExile: true, ballotNo: 1 });
    const [victim, voter] = state.players;
    state = cast(state, voter!.id, victim!.id);
    state = applyOk(state, { type: 'close_vote' });
    state = applyOk(state, { type: 'next' });
    expect(state.vote).toMatchObject({ doubleExile: true, ballotNo: 2, closed: false });
    expect(state.players.find((player) => player.id === victim!.id)?.alive).toBe(false);
  });

  it('таймер оправдательной речи 30 с передаёт слово следующему и запускает переголосование', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const [left, right] = idsByRole(state, 'civilian');
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    state = cast(state, mafia[0]!, left!);
    state = cast(state, sheriffId, left!);
    state = cast(state, mafia[1]!, right!);
    state = cast(state, doctorId, right!);
    const startedAt = 1_000_000;
    state = applyOk(state, { type: 'close_vote', now: startedAt });
    expect(state.phase).toBe('vote_speech');
    expect(state.deadlineAt).toBe(startedAt + 30_000);

    // Ранний таймаут отклоняется
    const early = applyRaw(state, { type: 'phase_timeout', now: startedAt + 29_999 });
    expect(early.error?.code).toBe('E_STATE_INVALID');

    // Act: истекла речь первого кандидата
    state = applyOk(state, { type: 'phase_timeout', now: startedAt + 30_000 });
    expect(state.phase).toBe('vote_speech');
    expect(state.voteSpeech?.speakerIndex).toBe(1);
    expect(state.deadlineAt).toBe(startedAt + 60_000);

    // Act: истекла речь второго — вход в переголосование
    state = applyOk(state, { type: 'phase_timeout', now: startedAt + 60_000 });
    expect(state.phase).toBe('vote');
    expect(state.voteSpeech).toBeNull();
    expect(state.vote?.candidates).toHaveLength(2);
    expect(state.vote?.roundNo).toBe(2);
  });

  it('досрочное закрытие учитывает только поданные голоса', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const victim = idsByRole(state, 'civilian')[0]!;
    const voters = state.players
      .filter((player) => player.id !== victim)
      .slice(0, 3);
    for (const voter of voters) {
      state = cast(state, voter.id, victim);
    }

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.vote?.result?.eliminatedId).toBe(victim);
    expect(state.vote?.result?.tallies).toEqual([{ seat: seatOfId(state, victim), count: 3 }]);
    expect(eventsOfType(state, 'vote_closed_by_host')).toHaveLength(1);
    expect(aliveSeats(state)).not.toContain(seatOfId(state, victim));
  });
});
