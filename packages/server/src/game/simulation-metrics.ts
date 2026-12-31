import { isMafiaRole, type GameState } from '@mafia/core';

export interface SimulationMetrics {
  sheriffChecks: number;
  sheriffMafiaFinds: number;
  doctorSaves: number;
  cityExiles: number;
  mafiaExiles: number;
  cityVotes: number;
  cityVotesAgainstMafia: number;
  sheriffRounds: number;
  doctorRounds: number;
}

export function emptyMetrics(): SimulationMetrics {
  return {
    sheriffChecks: 0, sheriffMafiaFinds: 0, doctorSaves: 0,
    cityExiles: 0, mafiaExiles: 0, cityVotes: 0, cityVotesAgainstMafia: 0,
    sheriffRounds: 0, doctorRounds: 0,
  };
}

/** Диагностика симулятора после партии. Эти данные не передаются ботам. */
export function measureGame(state: GameState, ballots?: readonly { voterSeat: number; targetSeat: number | null }[]): SimulationMetrics {
  const metrics = emptyMetrics();
  const bySeat = new Map(state.players.map((p) => [p.seat, p]));
  const byId = new Map(state.players.map((p) => [p.id, p]));
  for (const event of state.log) {
    const p = event.payload;
    if (event.type === 'sheriff_check') {
      metrics.sheriffChecks++;
      if (p.answer === 'mafia') metrics.sheriffMafiaFinds++;
    } else if (event.type === 'kill_cancelled_by_heal') {
      metrics.doctorSaves++;
    } else if (event.type === 'player_eliminated' && p.cause === 'vote' && typeof p.seat === 'number') {
      const player = bySeat.get(p.seat);
      if (player && isMafiaRole(player.role)) metrics.mafiaExiles++;
      else if (player) metrics.cityExiles++;
    } else if (!ballots && event.type === 'vote_accepted' && event.visibility.startsWith('player:')) {
      const voter = byId.get(event.visibility.slice(7));
      const target = typeof p.targetSeat === 'number' ? bySeat.get(p.targetSeat) : undefined;
      if (voter && !isMafiaRole(voter.role) && target) {
        metrics.cityVotes++;
        if (isMafiaRole(target.role)) metrics.cityVotesAgainstMafia++;
      }
    }
  }
  for (const ballot of ballots ?? []) {
    const voter = bySeat.get(ballot.voterSeat);
    const target = ballot.targetSeat === null ? undefined : bySeat.get(ballot.targetSeat);
    if (voter && !isMafiaRole(voter.role) && target) {
      metrics.cityVotes++;
      if (isMafiaRole(target.role)) metrics.cityVotesAgainstMafia++;
    }
  }
  for (const player of state.players) {
    const rounds = player.eliminatedAtRound ?? state.round;
    if (player.role === 'sheriff') metrics.sheriffRounds += rounds;
    if (player.role === 'doctor') metrics.doctorRounds += rounds;
  }
  return metrics;
}
