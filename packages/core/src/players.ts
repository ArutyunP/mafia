import type { GamePlayer, GameState, Role } from './types.js';

const ROLE_LABELS: Record<Role, string> = {
  civilian: 'Мирный житель',
  mafia: 'Мафия',
  don: 'Дон',
  sheriff: 'Шериф',
  doctor: 'Доктор',
};

export function roleLabel(role: Role): string {
  return ROLE_LABELS[role];
}

export function isMafiaRole(role: Role): boolean {
  return role === 'mafia' || role === 'don';
}

export function playerById(state: GameState, id: string): GamePlayer | undefined {
  return state.players.find((player) => player.id === id);
}

export function playerBySeat(state: GameState, seat: number): GamePlayer | undefined {
  return state.players.find((player) => player.seat === seat);
}

export function seatOf(state: GameState, id: string): number {
  const player = playerById(state, id);
  if (!player) {
    throw new Error(`Игрок ${id} не найден в партии`);
  }
  return player.seat;
}

export function alivePlayers(state: GameState): GamePlayer[] {
  return state.players.filter((player) => player.alive);
}

export function aliveMafia(state: GameState): GamePlayer[] {
  return state.players.filter((player) => player.alive && isMafiaRole(player.role));
}

export function idsByRole(state: GameState, role: Role): string[] {
  return state.players.filter((player) => player.alive && player.role === role).map((player) => player.id);
}
