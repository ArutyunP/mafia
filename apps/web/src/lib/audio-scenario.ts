/**
 * Соответствие событий партии и фраз медиапакета (§4.6.2).
 * Чистые функции: их проверяют тесты, воспроизведение — в `audio.ts`.
 */

import type { Phase, VoteResultPayload } from '../api/protocol';
import { numberPhraseId } from './audio';

export interface PhaseAudio {
  phrases: string[];
  /** undefined — музыку не трогать, null — остановить, id — включить (§4.6.4). */
  music: string | null | undefined;
  gapMs?: number;
}

export interface PhaseAudioContext {
  roundNo: number;
  mafiaCount: number;
  previousPhase?: Phase | null;
}

export function victoryMusic(winner: 'city' | 'mafia' | 'aborted'): string {
  return winner === 'city' ? 'M18' : winner === 'mafia' ? 'M19' : 'M3';
}

/** Фразы и музыка на входе в подфазу. */
export function phaseAudio(phase: Phase, context: PhaseAudioContext): PhaseAudio {
  const sleepPhrase: Partial<Record<Phase, string>> = {
    mafia_shot: 'P67', don_check: 'P68', sheriff_check: 'P69', doctor_heal: 'P70',
  };
  const sleep = context.previousPhase ? sleepPhrase[context.previousPhase] : undefined;
  const wakes: Partial<Record<Phase, string>> = {
    don_check: 'P05', sheriff_check: 'P06', doctor_heal: 'P07', night_resolve: '',
  };
  const wake = wakes[phase];
  if (sleep && context.previousPhase !== phase && wake !== undefined) {
    const music = phase === 'sheriff_check' ? 'M10' : phase === 'doctor_heal' ? 'M13' : 'M14';
    return { phrases: wake ? [sleep, wake] : [sleep], music, ...(wake ? { gapMs: 6000 } : {}) };
  }
  switch (phase) {
    case 'dealing':
      return { phrases: ['P01'], music: 'M15' };
    case 'greeting':
      return { phrases: ['P23'], music: undefined };
    case 'night_intro':
      return { phrases: ['P02'], music: 'M14' };
    case 'mafia_meet':
      // P03 только в первую ночь и только если мафии хотя бы двое (§4.1.9).
      return {
        phrases: context.roundNo === 1 && context.mafiaCount >= 2 ? ['P03'] : [],
        music: 'M12',
      };
    case 'mafia_shot':
      return { phrases: ['P04'], music: 'M14' };
    case 'don_check':
      return { phrases: ['P05'], music: 'M14' };
    case 'sheriff_check':
      return { phrases: ['P06'], music: 'M10' };
    case 'doctor_heal':
      return { phrases: ['P07'], music: 'M13' };
    case 'night_resolve':
      return { phrases: [], music: 'M14' };
    case 'morning':
      return { phrases: ['P08'], music: null };
    case 'day':
      return { phrases: ['P11'], music: 'M16' };
    case 'defense':
      // Оправдания выставленных кандидатов: без новой фразы, музыка заканчивается.
      return { phrases: [], music: undefined };
    case 'vote':
      return { phrases: ['P13'], music: 'M11' };
    case 'vote_speech':
      return { phrases: [], music: 'M11' };
    case 'last_word':
      return { phrases: [], music: 'M17' };
    case 'finished':
      return { phrases: [], music: undefined };
    default:
      return { phrases: [], music: undefined };
  }
}

/** P09 + число или P10 — после объявления утра. */
export function morningPhrases(killedSeat: number | null): string[] {
  if (killedSeat === null) {
    return ['P10'];
  }
  return ['P09', numberPhraseId(killedSeat)];
}

/**
 * P14a + число + P14b, P25 при первом равенстве, P24 при повторном, P16 без
 * изгнанного. Если за изгнанием следует последнее слово (П-20), после P14b
 * звучит P34a + число + P34b: «У игрока N есть тридцать секунд на последнее слово».
 */
export function voteResultPhrases(result: VoteResultPayload): string[] {
  if (result.doubleExileQueued) {
    return ['P24'];
  }
  if (result.eliminatedSeat !== null) {
    const phrases = ['P14a', numberPhraseId(result.eliminatedSeat), 'P14b'];
    if (result.lastWord === true) {
      phrases.push('P34a', numberPhraseId(result.eliminatedSeat), 'P34b');
    }
    return phrases;
  }
  return result.tie ? ['P25'] : ['P16'];
}

/** P17/P18 на финале, P20 при остановке партии. */
export function finalPhrases(winner: 'city' | 'mafia' | 'aborted'): string[] {
  if (winner === 'city') {
    return ['P17'];
  }
  if (winner === 'mafia') {
    return ['P18'];
  }
  return ['P20'];
}

/** P19a + числа мафии (по возрастанию мест). */
export function mafiaListPhrases(seats: number[]): string[] {
  if (seats.length === 0) {
    return [];
  }
  return ['P19a', ...seats.map((seat) => numberPhraseId(seat))];
}

/** P12 — ведущий закончил обсуждение (не играется автоматически). */
export const DAY_OVER_PHRASES = ['P12'];
/** P22 — время речи истекло. */
export const TIMER_EXPIRED_PHRASES = ['P22'];

/**
 * Озвучка подфазы на устройстве игрока: в `local` звучит только пульт ведущего,
 * в `remote` — каждое устройство (§4.6.5). `null` — игроку играть нечего.
 */
export function remotePhaseAudio(
  remote: boolean,
  phase: Phase,
  context: PhaseAudioContext,
): PhaseAudio | null {
  return remote ? phaseAudio(phase, context) : null;
}
