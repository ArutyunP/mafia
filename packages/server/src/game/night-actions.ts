import type { GameState, NightPhase, Phase, Role } from '@mafia/core';

export type NightActionKind = 'mafia_shot' | 'don_check' | 'sheriff_check' | 'doctor_heal';

/** Какие подфазы собирают действие игрока (§4.1.3). */
const ACTION_PHASE_KIND: Partial<Record<NightPhase, NightActionKind>> = {
  mafia_shot: 'mafia_shot',
  don_check: 'don_check',
  sheriff_check: 'sheriff_check',
  doctor_heal: 'doctor_heal',
};

/** Роли, которым принадлежит действие подфазы. */
const ACTOR_ROLES: Record<NightActionKind, Role[]> = {
  mafia_shot: ['mafia', 'don'],
  don_check: ['don'],
  sheriff_check: ['sheriff'],
  doctor_heal: ['doctor'],
};

export function actionKindForPhase(phase: Phase): NightActionKind | null {
  return ACTION_PHASE_KIND[phase as NightPhase] ?? null;
}

export function isNightActionPhase(phase: Phase): boolean {
  return actionKindForPhase(phase) !== null;
}

export function canActInPhase(kind: NightActionKind, role: Role): boolean {
  return ACTOR_ROLES[kind].includes(role);
}

/** Живые акторы подфазы: по одному на роль, у мафии — все живые чёрные. */
export function actorsForPhase(state: GameState, kind: NightActionKind): string[] {
  return state.players
    .filter((player) => player.alive && canActInPhase(kind, player.role))
    .map((player) => player.id);
}
