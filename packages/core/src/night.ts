import { emitEvent, hostEvent, playerEliminated } from './events.js';
import { aliveMafia, isMafiaRole, playerById, playerBySeat, seatOf } from './players.js';
import type { DomainEvent, GameState, NightPhase, NightResult, Phase } from './types.js';

/** Длительности подфаз по умолчанию, мс (§4.1.3, Д-3). */
export const DEFAULT_DURATIONS_MS: Record<Phase, number> = {
  lobby: 0,
  dealing: 3000,
  /** Знакомство игроков после раздачи карт; длительность задаёт ведущий. */
  greeting: 0,
  night: 0,
  morning: 0,
  day: 0,
  /** Оправдательная речь выставленного кандидата (по 30 с каждому). */
  defense: 30000,
  vote: 45000,
  /** Оправдательная речь одного кандидата при равенстве голосов. */
  vote_speech: 30000,
  /** Последнее слово изгнанного голосованием. */
  last_word: 30000,
  finished: 0,
  night_intro: 8000,
  mafia_meet: 20000,
  mafia_shot: 45000,
  don_check: 25000,
  sheriff_check: 30000,
  doctor_heal: 30000,
  night_resolve: 1000,
};

export function isNightPhase(phase: Phase): phase is NightPhase {
  return phase.startsWith('night_') || phase === 'mafia_meet' || phase === 'mafia_shot' || phase === 'don_check' || phase === 'sheriff_check' || phase === 'doctor_heal';
}

/**
 * Активные подфазы текущей ночи по порядку §4.1.3.
 * Подфазы выбывших ролей пропускаются целиком; знакомство — только ночь 1 и мафия ≥ 2.
 */
export function nightSequence(state: GameState): NightPhase[] {
  const sequence: NightPhase[] = ['night_intro'];
  if (state.round === 1 && aliveMafia(state).length >= 2) {
    sequence.push('mafia_meet');
  }
  sequence.push('mafia_shot');
  if (state.players.some((player) => player.alive && player.role === 'don')) {
    sequence.push('don_check');
  }
  if (state.players.some((player) => player.alive && player.role === 'sheriff')) {
    sequence.push('sheriff_check');
  }
  if (state.players.some((player) => player.alive && player.role === 'doctor')) {
    sequence.push('doctor_heal');
  }
  sequence.push('night_resolve');
  return sequence;
}

interface ShotDecision {
  targetId: string | null;
  tie: boolean;
  missed: boolean;
  donDecided: boolean;
}

/**
 * Р-1…Р-3. «Единогласно» = все живые мафиози назвали одну цель.
 * При расколе решает дон, если он жив; без дона — строгий максимум, при равенстве промах.
 * Буквальное прочтение AC-07: 2:1 при живом доне — решает дон.
 */
function decideShot(state: GameState, out: DomainEvent[]): ShotDecision {
  const cast = state.night.mafiaVotes.filter((vote) => {
    const actor = playerById(state, vote.actorId);
    return vote.targetId !== null && actor?.alive === true && isMafiaRole(actor.role);
  });

  if (cast.length === 0) {
    return { targetId: null, tie: false, missed: true, donDecided: false };
  }

  const distinctTargets = new Set(cast.map((vote) => vote.targetId!));
  if (distinctTargets.size === 1) {
    return { targetId: cast[0]!.targetId, tie: false, missed: false, donDecided: false };
  }

  const don = aliveMafia(state).find((player) => player.role === 'don');
  const donVote = don ? cast.find((vote) => vote.actorId === don.id) : undefined;
  if (donVote && donVote.targetId !== null) {
    emitEvent(
      state,
      out,
      hostEvent('don_decided', {
        donSeat: don!.seat,
        targetSeat: seatOf(state, donVote.targetId),
      }),
    );
    return { targetId: donVote.targetId, tie: false, missed: false, donDecided: true };
  }

  const counts = new Map<string, number>();
  for (const vote of cast) {
    counts.set(vote.targetId!, (counts.get(vote.targetId!) ?? 0) + 1);
  }
  const maxCount = Math.max(...counts.values());
  const leaders = [...counts.entries()].filter(([, count]) => count === maxCount);
  if (leaders.length === 1) {
    return { targetId: leaders[0]![0], tie: false, missed: false, donDecided: false };
  }
  return { targetId: null, tie: true, missed: true, donDecided: false };
}

/**
 * Разрешение ночи: выстрел, лечение, проверки, выбывание.
 * Возвращает NightResult и пишет события в out; выбывший помечается сразу.
 */
export function resolveNight(state: GameState, out: DomainEvent[]): NightResult {
  const decision = decideShot(state, out);

  const shotSeats = state.night.mafiaVotes.map((vote) => ({
    actorSeat: playerById(state, vote.actorId)?.seat ?? 0,
    targetSeat: vote.targetId ? playerById(state, vote.targetId)?.seat ?? null : null,
  }));

  if (decision.targetId && !decision.tie) {
    emitEvent(
      state,
      out,
      hostEvent('mafia_shot', {
        targetSeat: seatOf(state, decision.targetId),
        votes: shotSeats,
        donDecided: decision.donDecided,
      }),
    );
  } else if (decision.tie) {
    emitEvent(state, out, hostEvent('mafia_shot_tie', { votes: shotSeats }));
  } else {
    emitEvent(state, out, hostEvent('mafia_shot_missed', { votes: shotSeats }));
  }

  const healTargetId = state.night.doctorActed ? state.night.doctorHealTargetId : null;
  const healed = healTargetId !== null && healTargetId === decision.targetId;
  if (healed) {
    emitEvent(
      state,
      out,
      hostEvent('kill_cancelled_by_heal', {
        targetSeat: healTargetId ? seatOf(state, healTargetId) : null,
      }),
    );
  }

  const killedId = decision.targetId !== null && !healed ? decision.targetId : null;
  if (killedId) {
    const victim = playerById(state, killedId);
    if (victim) {
      victim.alive = false;
      victim.eliminatedAtRound = state.round;
      victim.eliminatedCause = 'night';
      const payload: Record<string, unknown> = {
        seat: victim.seat,
        cause: 'night',
        roundNo: state.round,
      };
      if (state.settings.revealEliminatedRole) {
        payload.role = victim.role;
      }
      emitEvent(state, out, playerEliminated(payload));
    }
  }

  const result: NightResult = {
    shotTargetId: decision.targetId,
    killedId,
    healed,
    cancelled: healed,
    tie: decision.tie,
    missed: decision.missed,
    donDecided: decision.donDecided,
  };

  state.doctorLastTargetId = healTargetId;
  state.doctorLastRound = state.round;
  state.night.resolved = result;

  emitEvent(
    state,
    out,
    hostEvent('night_resolved', {
      killedSeat: killedId ? playerById(state, killedId)?.seat ?? null : null,
      shotSeat: decision.targetId ? playerById(state, decision.targetId)?.seat ?? null : null,
      healedSeat: healTargetId ? playerById(state, healTargetId)?.seat ?? null : null,
      healed,
      cancelled: healed,
      tie: decision.tie,
      missed: decision.missed,
      donDecided: decision.donDecided,
      donCheck: state.night.donCheck,
      sheriffCheck: state.night.sheriffCheck,
    }),
  );

  return result;
}

/** Цель проверки: жива и не сам проверяющий (Р-12). */
export function checkTarget(state: GameState, actorId: string, targetSeat: number) {
  const target = playerBySeat(state, targetSeat);
  if (!target || !target.alive) {
    return null;
  }
  if (target.id === actorId) {
    return null;
  }
  return target;
}
