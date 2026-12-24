import { playerBySeat, playerById, seatOf } from './players.js';
import type { GameState, Vote, VoteResult } from './types.js';

/**
 * Подсчёт голосов по Г-1…Г-6.
 * Воздержавшиеся не считаются; изгнан только строгий максимум;
 * равенство максимумов помечается как переголосование.
 */
export function tallyVotes(state: GameState, votes: readonly Vote[], roundNo: number): VoteResult {
  const counts = new Map<string, number>();
  for (const vote of votes) {
    if (vote.abstain || vote.targetId === null) {
      continue;
    }
    counts.set(vote.targetId, (counts.get(vote.targetId) ?? 0) + 1);
  }

  const tallies = [...counts.entries()]
    .map(([targetId, count]) => ({ seat: seatOf(state, targetId), count }))
    .sort((left, right) => right.count - left.count || left.seat - right.seat);

  const maxCount = tallies[0]?.count ?? 0;
  const leaderSeats = tallies.filter((row) => row.count === maxCount).map((row) => row.seat);
  const leaderIds = leaderSeats
    .map((seat) => playerBySeat(state, seat))
    .flatMap((player) => (player ? [player.id] : []));

  return {
    eliminatedId: leaderIds.length === 1 ? leaderIds[0]! : null,
    tallies,
    tie: leaderIds.length > 1,
    roundNo,
    revote: leaderIds.length > 1,
  };
}

/** Цель голоса допустима: жива, не сам голосующий, при переголосовании — только лидер. */
export function isVoteTargetAllowed(
  state: GameState,
  voterId: string,
  targetId: string,
  candidates: readonly string[] | null,
): boolean {
  if (voterId === targetId) {
    return false;
  }
  const target = playerById(state, targetId);
  if (!target || !target.alive) {
    return false;
  }
  if (candidates && !candidates.includes(targetId)) {
    return false;
  }
  return true;
}

/** Голосовать может любой живой игрок; `candidates` ограничивает только цели. */
export function canVote(state: GameState, voterId: string, _candidates: readonly string[] | null): boolean {
  const voter = playerById(state, voterId);
  if (!voter || !voter.alive) {
    return false;
  }
  return true;
}
