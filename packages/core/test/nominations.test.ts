import { describe, expect, it } from 'vitest';
import {
  advanceTo,
  aliveSeats,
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

/** Партия 8 игроков в фазе дня (ночь промахом, утро объявлено). */
function startDay(n = 8): GameState {
  let state = newGame({ n, settings: { votingMode: 'app' } });
  state = advanceTo(state, 'night_resolve');
  state = next(state); // morning
  state = next(state); // day
  return state;
}

function nominate(state: GameState, actorId: string, targetSeats: number[]): GameState {
  return applyOk(state, { type: 'nominate', actorId, targetSeats });
}

function cast(state: GameState, voterId: string, targetId: string | null): GameState {
  return applyOk(state, {
    type: 'cast_vote',
    actorId: voterId,
    targetSeat: targetId === null ? null : seatOfId(state, targetId),
    abstain: targetId === null,
  });
}

describe('Выставление кандидатов и оправдания', () => {
  it('выставляются до двух других живых, список кандидатов — уникальные по возрастанию', () => {
    // Arrange
    let state = startDay(8);
    const voter = idsByRole(state, 'civilian')[0]!;
    const [first, second, third] = idsByRole(state, 'civilian').slice(1);
    const seats = [second!, third!].map((id) => seatOfId(state, id)).sort((a, b) => a - b);

    // Act
    state = nominate(state, voter, seats);

    // Assert
    expect(state.nominations).toEqual([{ voterId: voter, targetIds: [second!, third!] }]);
    const event = eventsOfType(state, 'nomination_cast').at(-1);
    expect(event?.payload).toMatchObject({
      actorSeat: seatOfId(state, voter),
      targetSeats: seats,
      candidates: seats,
    });
    // Никто не сменил фазу: день продолжается
    expect(state.phase).toBe('day');
    expect(first).toBeTruthy();
  });

  it('повторное выставление заменяет выбор, пустой список — воздержался', () => {
    // Arrange
    let state = startDay(8);
    const [voter, one, two] = idsByRole(state, 'civilian');
    const oneSeat = seatOfId(state, one!);
    const twoSeat = seatOfId(state, two!);
    state = nominate(state, voter!, [oneSeat]);

    // Act: замена на другого
    state = nominate(state, voter!, [twoSeat]);
    expect(state.nominations).toEqual([{ voterId: voter!, targetIds: [two!] }]);

    // Act: воздержался
    state = nominate(state, voter!, []);
    expect(state.nominations).toEqual([{ voterId: voter!, targetIds: [] }]);
  });

  it('себя, чужой номер, мёртвого, дубли и больше двух выставить нельзя', () => {
    // Arrange
    const state = startDay(8);
    const [voter, one, two, three] = idsByRole(state, 'civilian');
    const voterSeat = seatOfId(state, voter!);
    const seats = [one!, two!, three!].map((id) => seatOfId(state, id));

    // Assert
    expect(
      applyRaw(state, { type: 'nominate', actorId: voter!, targetSeats: [voterSeat] }).error?.code,
    ).toBe('E_TARGET_INVALID');
    expect(
      applyRaw(state, { type: 'nominate', actorId: voter!, targetSeats: [99] }).error?.code,
    ).toBe('E_TARGET_INVALID');
    expect(
      applyRaw(state, { type: 'nominate', actorId: voter!, targetSeats: [seats[0]!, seats[0]!] })
        .error?.code,
    ).toBe('E_TARGET_INVALID');
    expect(
      applyRaw(state, { type: 'nominate', actorId: voter!, targetSeats: seats }).error?.code,
    ).toBe('E_TARGET_INVALID');
    // Не в фазе дня — отклоняется
    const notDay = { ...state, phase: 'vote' as const };
    expect(
      applyRaw(notDay, { type: 'nominate', actorId: voter!, targetSeats: [seats[0]!] }).error?.code,
    ).toBe('E_NOT_YOUR_TURN');
  });

  it('после дня с выставленными идут оправдания по 30 с, затем голосование только по ним', () => {
    // Arrange
    let state = startDay(8);
    const [voter, a, b] = idsByRole(state, 'civilian');
    const seats = [seatOfId(state, a!), seatOfId(state, b!)].sort((left, right) => left - right);
    state = nominate(state, voter!, seats);

    // Act: день → оправдания
    const startedAt = 1_000_000;
    state = next(state, { now: startedAt });
    expect(state.phase).toBe('defense');
    expect(state.defense).toEqual({ candidates: [a!, b!], speakerIndex: 0 });
    expect(state.deadlineAt).toBe(startedAt + 30_000);
    expect(eventsOfType(state, 'defense').at(-1)?.payload).toMatchObject({
      candidates: seats,
      speakerSeat: seats[0],
      index: 0,
      total: 2,
    });

    // Реплика не-выступающего отклоняется
    const wrongSpeaker = applyRaw(state, {
      type: 'speech',
      actorId: voter!,
      kind: 'sheriff_reveal',
      targetSeat: null,
      text: 'Не мой ход',
      phraseIds: [],
      now: startedAt + 1_000,
    });
    expect(wrongSpeaker.error?.code).toBe('E_FORBIDDEN');

    // Ход ведущего: слово второму выставленному
    state = next(state, { now: startedAt + 10_000 });
    expect(state.phase).toBe('defense');
    expect(state.defense?.speakerIndex).toBe(1);
    expect(eventsOfType(state, 'defense').at(-1)?.payload).toMatchObject({
      speakerSeat: seats[1],
      index: 1,
    });

    // После последнего — голосование только по выставленным, это не переголосование
    state = next(state, { now: startedAt + 20_000 });
    expect(state.phase).toBe('vote');
    expect(state.defense).toBeNull();
    expect(state.vote?.candidates).toEqual([a!, b!]);
    expect(state.vote?.isRevote).toBe(false);
    expect(eventsOfType(state, 'phase_changed').at(-1)?.payload).toMatchObject({
      phase: 'vote',
      candidates: seats,
      revote: false,
    });

    // Цель голосования — только выставленный
    const outsider = state.players.find(
      (player) => player.alive && !state.vote?.candidates?.includes(player.id),
    )!;
    const invalid = applyRaw(state, {
      type: 'cast_vote',
      actorId: voter!,
      targetSeat: outsider.seat,
    });
    expect(invalid.error?.code).toBe('E_TARGET_INVALID');
  });

  it('таймер оправдания истёк — слово следующему, после последнего — голосование', () => {
    // Arrange
    let state = startDay(8);
    const [voter, only] = idsByRole(state, 'civilian');
    state = nominate(state, voter!, [seatOfId(state, only!)]);
    const startedAt = 2_000_000;
    state = next(state, { now: startedAt });
    expect(state.phase).toBe('defense');
    expect(state.deadlineAt).toBe(startedAt + 30_000);

    // Ранний таймаут отклоняется
    expect(
      applyRaw(state, { type: 'phase_timeout', now: startedAt + 29_999 }).error?.code,
    ).toBe('E_STATE_INVALID');

    // Act
    state = applyOk(state, { type: 'phase_timeout', now: startedAt + 30_000 });
    expect(state.phase).toBe('vote');
    expect(state.vote?.candidates).toEqual([only!]);
  });

  it('если никто никого не выставил — из дня сразу в голосование по всем живым', () => {
    // Arrange
    let state = startDay(8);
    const [voter, other] = idsByRole(state, 'civilian');
    state = nominate(state, voter!, [seatOfId(state, other!)]);
    // Воздержался — список опустел
    state = nominate(state, voter!, []);

    // Act
    state = next(state, { now: 3_000_000 });

    // Assert
    expect(state.phase).toBe('vote');
    expect(state.defense).toBeNull();
    expect(state.vote?.candidates).toBeNull();
    expect(state.vote?.isRevote).toBe(false);
  });

  it('равенство в голосовании по выставленным ведёт в переголосование среди лидеров', () => {
    // Arrange
    let state = startDay(8);
    const [voter, left, right] = idsByRole(state, 'civilian');
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    state = nominate(state, voter!, [seatOfId(state, left!), seatOfId(state, right!)]);
    state = next(state); // defense
    state = next(state); // defense: второй
    state = next(state); // vote
    expect(state.phase).toBe('vote');
    state = cast(state, mafia[0]!, left!);
    state = cast(state, sheriffId, left!);
    state = cast(state, mafia[1]!, right!);
    state = cast(state, doctorId, right!);

    // Act: равенство среди выставленных — речи, затем переголосование лидеров
    state = applyOk(state, { type: 'close_vote', now: 4_000_000 });
    expect(state.phase).toBe('vote_speech');
    expect(state.vote?.result?.tie).toBe(true);
    expect(state.vote?.result?.revote).toBe(true);
    expect(state.vote?.isRevote).toBe(false);
    state = next(state);
    state = next(state);
    expect(state.phase).toBe('vote');
    expect(state.vote?.isRevote).toBe(true);
    expect(eventsOfType(state, 'phase_changed').at(-1)?.payload).toMatchObject({
      phase: 'vote',
      revote: true,
    });
    expect(state.vote?.candidates).toHaveLength(2);
  });

  it('голосование по всем живым после воздержания всех даёт переголосование лидеров', () => {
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

    // Act
    state = applyOk(state, { type: 'close_vote' });
    state = next(state);
    state = next(state);

    // Assert: это переголосование, хотя candidates не null
    expect(state.phase).toBe('vote');
    expect(state.vote?.candidates).toHaveLength(2);
    expect(state.vote?.isRevote).toBe(true);
  });
});

describe('Флаг последнего слова в vote_result', () => {
  it('lastWord=true, когда за изгнанием следует последнее слово', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const victim = idsByRole(state, 'civilian')[0]!;
    const rival = idsByRole(state, 'civilian')[1]!;
    state = cast(state, idByRole(state, 'mafia'), victim);
    state = cast(state, idsByRole(state, 'mafia')[1]!, victim);
    state = cast(state, idByRole(state, 'sheriff'), victim);
    state = cast(state, idByRole(state, 'doctor'), rival);

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.phase).toBe('last_word');
    expect(eventsOfType(state, 'vote_result').at(-1)?.payload.lastWord).toBe(true);
  });

  it('lastWord=false, когда изгнание завершает партию', () => {
    // Arrange: живы только мафия, шериф и мирный; город изгоняет последнюю мафию
    let state = startVotingGame({ n: 8 });
    const mafiaId = idByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const civilianId = idsByRole(state, 'civilian')[0]!;
    const keep = new Set([mafiaId, sheriffId, civilianId]);
    for (const player of state.players) {
      if (!keep.has(player.id)) {
        player.alive = false;
      }
    }
    state = cast(state, sheriffId, mafiaId);
    state = cast(state, civilianId, mafiaId);

    // Act
    state = applyOk(state, { type: 'close_vote' });

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('city');
    expect(eventsOfType(state, 'vote_result').at(-1)?.payload.lastWord).toBe(false);
    expect(aliveSeats(state)).not.toContain(seatOfId(state, mafiaId));
  });
});
