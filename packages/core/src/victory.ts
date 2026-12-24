import { isMafiaRole } from './players.js';
import type { GameState, Winner } from './types.js';

export interface SideCounts {
  mafia: number;
  city: number;
}

export function countAlive(state: GameState): SideCounts {
  let mafia = 0;
  let city = 0;
  for (const player of state.players) {
    if (!player.alive) {
      continue;
    }
    if (isMafiaRole(player.role)) {
      mafia += 1;
    } else {
      city += 1;
    }
  }
  return { mafia, city };
}

/**
 * П-1…П-4: сначала город (мафии 0), затем мафия (мафии ≥ горожан).
 * Возвращает null, пока партия продолжается.
 */
export function determineWinner(state: GameState): Extract<Winner, 'city' | 'mafia'> | null {
  const { mafia, city } = countAlive(state);
  if (mafia === 0) {
    return 'city';
  }
  if (mafia >= city) {
    return 'mafia';
  }
  return null;
}
