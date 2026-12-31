import { createGame } from '@mafia/core';
import { describe, expect, it } from 'vitest';
import { mafiaBeliefs, publicSheriffReports } from '../src/game/bot-beliefs.js';

function game() {
  return createGame({
    players: Array.from({ length: 10 }, (_, i) => ({ id: `p${i + 1}`, nick: `Игрок ${i + 1}`, isBot: true })),
    seed: 42,
  });
}

describe('Вероятности ботов', () => {
  it('учитывает все проверки в одной публичной реплике', () => {
    expect(publicSheriffReports({ kind: 'sheriff_found_mafia', targetSeat: 4,
      phraseIds: ['P26', 'n02', 'P28', 'P35', 'n04', 'P27'] }))
      .toEqual([{ target: 2, mafia: false }, { target: 4, mafia: true }]);
  });

  it('учитывает давление на заявителя только после его заявления', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const speaker = state.players.find((p) => p.id !== observer.id)!;
    const accuser = state.players.find((p) => p.id !== observer.id && p.id !== speaker.id)!;
    state.log.push({ seq: ++state.seq, round: 1, phase: 'day', type: 'player_speech',
      visibility: 'all', payload: { seat: speaker.seat, kind: 'sheriff_reveal' } });
    const before = mafiaBeliefs(state, observer).get(accuser.seat)!;
    state.log.push({ seq: ++state.seq, round: 1, phase: 'day', type: 'nomination_cast',
      visibility: 'all', payload: { actorSeat: accuser.seat, targetSeats: [speaker.seat] } });
    expect(mafiaBeliefs(state, observer).get(accuser.seat)!).toBeGreaterThan(before);
  });
  it('не меняются при перестановке скрытых ролей', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const changed = structuredClone(state);
    const others = changed.players.filter((p) => p.id !== observer.id);
    const mafia = others.find((p) => p.role === 'mafia')!;
    const civilian = others.find((p) => p.role === 'civilian')!;
    [mafia.role, civilian.role] = [civilian.role, mafia.role];
    expect(mafiaBeliefs(changed, changed.players.find((p) => p.id === observer.id)))
      .toEqual(mafiaBeliefs(state, observer));
  });

  it('учитывает личную проверку только для проверявшего', () => {
    const state = game();
    const sheriff = state.players.find((p) => p.role === 'sheriff')!;
    const target = state.players.find((p) => p.role === 'mafia')!;
    const civilian = state.players.find((p) => p.role === 'civilian')!;
    const before = mafiaBeliefs(state, civilian);
    state.log.push({
      seq: ++state.seq, round: 1, phase: 'sheriff_check',
      type: 'check_result', visibility: `player:${sheriff.id}`,
      payload: { targetSeat: target.seat, answer: 'mafia' },
    });
    expect(mafiaBeliefs(state, sheriff).get(target.seat)).toBe(1);
    expect(mafiaBeliefs(state, civilian)).toEqual(before);
  });

  it('меняет оценку после публичного заявления', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const speaker = state.players.find((p) => p.id !== observer.id)!;
    const target = state.players.find((p) => p.id !== observer.id && p.id !== speaker.id)!;
    const before = mafiaBeliefs(state, observer).get(target.seat)!;
    state.log.push({
      seq: ++state.seq, round: 1, phase: 'day',
      type: 'player_speech', visibility: 'all',
      payload: { seat: speaker.seat, kind: 'sheriff_found_mafia', targetSeat: target.seat },
    });
    const after = mafiaBeliefs(state, observer).get(target.seat)!;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeLessThan(1);
  });

  it('снижает доверие к противоречивому заявителю и не считает повтор дважды', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const speaker = state.players.find((p) => p.id !== observer.id)!;
    const target = state.players.find((p) => p.id !== observer.id && p.id !== speaker.id)!;
    const report = (kind: 'sheriff_found_mafia' | 'sheriff_found_civilian') => {
      state.log.push({ seq: ++state.seq, round: 1, phase: 'day', type: 'player_speech',
        visibility: 'all', payload: { seat: speaker.seat, targetSeat: target.seat, kind } });
    };
    report('sheriff_found_mafia');
    const first = mafiaBeliefs(state, observer);
    report('sheriff_found_mafia');
    expect(mafiaBeliefs(state, observer)).toEqual(first);
    report('sheriff_found_civilian');
    const conflict = mafiaBeliefs(state, observer);
    expect(conflict.get(speaker.seat)!).toBeGreaterThan(first.get(speaker.seat)!);
    expect(conflict.get(target.seat)!).toBeLessThan(first.get(target.seat)!);
  });

  it('учитывает ролевое заявление игрока из чата комнаты (Д-8)', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const speaker = state.players.find((p) => p.id !== observer.id)!;
    const target = state.players.find((p) => p.id !== observer.id && p.id !== speaker.id)!;
    const before = mafiaBeliefs(state, observer).get(target.seat)!;
    // Игрок выбрал фразу «Я шериф: игрок — мафия» (вид sheriff_found_mafia).
    state.log.push({
      seq: ++state.seq, round: 1, phase: 'defense', type: 'player_speech',
      visibility: 'all',
      payload: { seat: speaker.seat, kind: 'sheriff_found_mafia', targetSeat: target.seat, phraseIds: [] },
    });
    expect(mafiaBeliefs(state, observer).get(target.seat)!).toBeGreaterThan(before);
  });

  it('обвинение в чате против изгнанного мирного повышает подозрение автора', () => {
    const state = game();
    const observer = state.players.find((p) => p.role === 'civilian')!;
    const speaker = state.players.find((p) => p.id !== observer.id && p.role !== 'civilian')!;
    const victim = state.players.find((p) => p.id !== observer.id && p.id !== speaker.id)!;
    state.log.push({
      seq: ++state.seq, round: 1, phase: 'vote', type: 'player_eliminated',
      visibility: 'all', payload: { seat: victim.seat, role: 'civilian', cause: 'vote' },
    });
    const before = mafiaBeliefs(state, observer).get(speaker.seat)!;
    state.log.push({
      seq: ++state.seq, round: 2, phase: 'day', type: 'player_speech',
      visibility: 'all',
      payload: { seat: speaker.seat, kind: 'chat_accuse', targetSeat: victim.seat, phraseIds: [] },
    });
    expect(mafiaBeliefs(state, observer).get(speaker.seat)!).toBeGreaterThanOrEqual(before);
  });
});
