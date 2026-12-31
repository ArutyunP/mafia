import {
  isMafiaRole,
  type BotProfile,
  type DomainEvent,
  type GamePlayer,
  type GameState,
  type Phase,
  type SpeechKind,
} from '@mafia/core';
import type { GameService } from './game-service.js';
import { actionKindForPhase, actorsForPhase } from './night-actions.js';
import { beliefScores, mafiaBeliefs, publicSheriffReports } from './bot-beliefs.js';
import type {
  HostActionAdviceAction,
  HostActionRecommendation,
} from '../protocol.js';

type Timer = ReturnType<typeof setTimeout>;

/** Вариант словесной формулировки реплики (v0.16, Б-41). */
export type SpeechVariant = 'classic' | 'alt';

export interface BotServiceOptions {
  /** Задержка перед репликой шерифа в дне и голосом бота, мс. */
  dayAnnounceDelayMs?: number;
  voteDelayMs?: number;
  /** За сколько до дедлайна бот-мафия перестаёт ждать человека. */
  waitMarginMs?: number;
  /** Минимальная и максимальная задержка дневной реплики бота (Б-40), мс; по умолчанию 2000–5000. */
  speechDelayMinMs?: number;
  speechDelayMaxMs?: number;
  /** Выбор формулировки (Б-41): auto — по hash партии, classic/alt — принудительно (тесты). */
  speechVariant?: 'auto' | SpeechVariant;
  /** Правило «иногда молчит» (Б-43): auto — по профилю, never — не молчать (тесты). */
  silence?: 'auto' | 'never';
  /** Длительность озвучки цепочки фраз, мс (Б-42); по умолчанию 0 — без ожидания звука. */
  speechDurationMs?: (phraseIds: readonly string[]) => number;
  random?: () => number;
  now?: () => number;
  /**
   * Таймеры бота (v0.18, Б-53): по умолчанию реальные `setTimeout`/`clearTimeout`;
   * симулятор партий подменяет их виртуальными часами.
   */
  setTimer?: (callback: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

/** Запланированная реплика бота в фазе (Б-22…Б-26). */
interface BotUtterance {
  actorId: string;
  kind: SpeechKind;
  targetSeat: number | null;
}

/** Профиль бота из игрока партии; по умолчанию «аналитик» (Б-45). */
export function botProfileOf(player: Pick<GamePlayer, 'botProfile'>): BotProfile {
  return player.botProfile ?? 'analyst';
}

/** Вероятность промолчать для запланированной (не ролевой) реплики, % (Б-43). */
export const BOT_SILENCE_PERCENT: Record<BotProfile, number> = {
  novice: 25,
  analyst: 10,
  aggressor: 5,
};

/** Виды реплик, к которым применяется «иногда молчит» (Б-43): ролевые не глушатся. */
const SILENCEABLE_KINDS: ReadonlySet<SpeechKind> = new Set<SpeechKind>([
  'morning_killed_news',
  'morning_lucky',
  'morning_quiet',
  'accuse_suspicious',
  'defend_ally',
]);

/**
 * Промолчит ли бот с запланированной репликой (Б-43): для не-ролевых видов
 * из `SILENCEABLE_KINDS` — детерминированно по `hash` партии, круга, фазы, бота,
 * вида и цели; вероятность — по профилю (`BOT_SILENCE_PERCENT`).
 */
export function shouldBotStaySilent(
  state: GameState,
  speaker: GamePlayer,
  kind: SpeechKind,
  targetSeat: number | null,
): boolean {
  if (!SILENCEABLE_KINDS.has(kind)) {
    return false;
  }
  const percent = BOT_SILENCE_PERCENT[botProfileOf(speaker)];
  const value =
    hash(
      `${state.gameId}:${state.round}:${state.phaseId}:${speaker.id}:${kind}:${targetSeat ?? '-'}:silence`,
    ) % 100;
  return value < percent;
}

/**
 * Диапазон задержки реплики по профилю (Б-40, Б-45): новичок — верхняя
 * половина базового диапазона, аналитик — весь диапазон, агрессор — нижняя.
 */
export function speechDelayRange(
  profile: BotProfile,
  minMs: number,
  maxMs: number,
): { min: number; max: number } {
  const span = Math.max(0, maxMs - minMs);
  if (span === 0) {
    return { min: minMs, max: minMs };
  }
  if (profile === 'novice') {
    return { min: minMs + Math.ceil(span / 2), max: maxMs };
  }
  if (profile === 'aggressor') {
    return { min: minMs, max: minMs + Math.floor(span / 2) };
  }
  return { min: minMs, max: maxMs };
}

/**
 * Текст и цепочка фраз для реплики бота (§4.6.2, P26–P33, P47–P66).
 * `classic` — прежние P26–P46, `alt` — альтернативная формулировка P47–P66.
 */
export function speechScript(
  kind: SpeechKind,
  targetSeat: number | null,
  variant: SpeechVariant = 'classic',
): { text: string; phraseIds: string[] } {
  const number = targetSeat === null ? null : `n${String(targetSeat).padStart(2, '0')}`;
  if (variant === 'alt') {
    switch (kind) {
      case 'sheriff_found_mafia':
        return {
          text: `Я шериф. Этой ночью я проверил игрока ${targetSeat ?? '?'} — он мафия.`,
          phraseIds: number ? ['P47', number, 'P49'] : ['P47', 'P49'],
        };
      case 'sheriff_found_civilian':
        return {
          text: `Я шериф. Этой ночью я проверил игрока ${targetSeat ?? '?'} — он мирный.`,
          phraseIds: number ? ['P47', number, 'P50'] : ['P47', 'P50'],
        };
      case 'sheriff_reveal':
        return { text: 'Я шериф этого города.', phraseIds: ['P51'] };
      case 'doctor_reveal':
        return { text: 'Я доктор этого города.', phraseIds: ['P52'] };
      case 'lie_doctor':
        return { text: 'Я ошибся. На самом деле я доктор.', phraseIds: ['P53'] };
      case 'lie_sheriff':
        return { text: 'Я ошибся. На самом деле я шериф.', phraseIds: ['P54'] };
      case 'lie_civilian':
        return {
          text: 'Я ошибся. На самом деле я обычный мирный житель.',
          phraseIds: ['P55'],
        };
      case 'claim_civilian':
        return { text: 'Я простой мирный житель.', phraseIds: ['P56'] };
      case 'morning_killed_news':
        return {
          text: `Этой ночью убили игрока ${targetSeat ?? '?'}. Жаль, он был мирным жителем.`,
          phraseIds: number ? ['P57', number, 'P58'] : ['P57', 'P58'],
        };
      case 'morning_lucky':
        return { text: 'Хорошо, что не меня.', phraseIds: ['P59'] };
      case 'morning_quiet':
        return { text: 'Ночью никто не погиб. Странно.', phraseIds: ['P60'] };
      case 'accuse_suspicious':
        return {
          text: `Мне не нравится игрок ${targetSeat ?? '?'}. По-моему, он мафия.`,
          phraseIds: number ? ['P61', number, 'P62'] : ['P61', 'P62'],
        };
      case 'defend_ally':
        return {
          text: `Не нужно трогать игрока ${targetSeat ?? '?'}. Он точно не мафия.`,
          phraseIds: number ? ['P63', number, 'P64'] : ['P63', 'P64'],
        };
      case 'support_sheriff':
        return { text: 'Я верю, что он настоящий шериф.', phraseIds: ['P65'] };
      case 'support_doctor':
        return { text: 'Я верю, что он настоящий доктор.', phraseIds: ['P66'] };
      default:
        return { text: 'Я простой мирный житель.', phraseIds: ['P56'] };
    }
  }
  switch (kind) {
    case 'sheriff_found_mafia':
      return {
        text: `Я шериф. Ночью я проверил игрока ${targetSeat ?? '?'} — он мафия.`,
        phraseIds: number ? ['P26', number, 'P27'] : ['P26', 'P27'],
      };
    case 'sheriff_found_civilian':
      return {
        text: `Я шериф. Ночью я проверил игрока ${targetSeat ?? '?'} — он мирный.`,
        phraseIds: number ? ['P26', number, 'P28'] : ['P26', 'P28'],
      };
    case 'sheriff_reveal':
      return { text: 'Я шериф.', phraseIds: ['P29'] };
    case 'doctor_reveal':
      return { text: 'Я доктор.', phraseIds: ['P30'] };
    case 'lie_doctor':
      return { text: 'Я ошибся. Я доктор.', phraseIds: ['P31'] };
    case 'lie_sheriff':
      return { text: 'Я ошибся. Я шериф.', phraseIds: ['P32'] };
    case 'lie_civilian':
      return { text: 'Я ошибся. Я обычный мирный житель.', phraseIds: ['P33'] };
    case 'claim_civilian':
      return { text: 'Я обычный мирный житель.', phraseIds: ['P36'] };
    case 'morning_killed_news':
      return {
        text: `Ночью убили игрока ${targetSeat ?? '?'}. Жаль, он был мирным.`,
        phraseIds: number ? ['P37', number, 'P38'] : ['P37', 'P38'],
      };
    case 'morning_lucky':
      return { text: 'Повезло, что не меня.', phraseIds: ['P39'] };
    case 'morning_quiet':
      return { text: 'Ночью никто не погиб. Это подозрительно.', phraseIds: ['P40'] };
    case 'accuse_suspicious':
      return {
        text: `Я подозреваю игрока ${targetSeat ?? '?'}. Мне кажется, он мафия.`,
        phraseIds: number ? ['P41', number, 'P42'] : ['P41', 'P42'],
      };
    case 'defend_ally':
      return {
        text: `Не трогайте игрока ${targetSeat ?? '?'}. Он не мафия.`,
        phraseIds: number ? ['P43', number, 'P44'] : ['P43', 'P44'],
      };
    case 'support_sheriff':
      return { text: 'Я верю, что он шериф.', phraseIds: ['P45'] };
    case 'support_doctor':
      return { text: 'Я верю, что он доктор.', phraseIds: ['P46'] };
    default:
      return { text: 'Я обычный мирный житель.', phraseIds: ['P36'] };
  }
}

interface CheckRecord {
  targetSeat: number;
  answer: string;
}

/**
 * Реплика шерифа-бота при вскрытии (§4.11.2, Б-16): перечисляет всех, кого он
 * успел проверить, и результат каждой проверки. Первая проверка — P26, каждая
 * следующая — P35, вердикт — P27 (мафия) или P28 (мирный).
 */
export function sheriffReportScript(
  checks: ReadonlyArray<{ targetSeat: number; answer: string }>,
  variant: SpeechVariant = 'classic',
): { kind: SpeechKind; targetSeat: number; text: string; phraseIds: string[] } {
  const alt = variant === 'alt';
  const textParts: string[] = [];
  const phraseIds: string[] = [];
  checks.forEach((check, index) => {
    const number = `n${String(check.targetSeat).padStart(2, '0')}`;
    const mafia = check.answer === 'mafia';
    const verdict = mafia ? 'он мафия' : 'он мирный';
    const prefix = alt
      ? index === 0
        ? `Я шериф. Этой ночью я проверил игрока ${check.targetSeat}`
        : `Кроме того, я проверил игрока ${check.targetSeat}`
      : index === 0
        ? `Я шериф. Ночью я проверил игрока ${check.targetSeat}`
        : `Я также проверил игрока ${check.targetSeat}`;
    textParts.push(`${prefix} — ${verdict}.`);
    if (alt) {
      phraseIds.push(index === 0 ? 'P47' : 'P48', number, mafia ? 'P49' : 'P50');
    } else {
      phraseIds.push(index === 0 ? 'P26' : 'P35', number, mafia ? 'P27' : 'P28');
    }
  });
  const foundMafia = checks.filter((check) => check.answer === 'mafia').at(-1);
  const last = checks.at(-1)!;
  return {
    kind: foundMafia ? 'sheriff_found_mafia' : 'sheriff_found_civilian',
    targetSeat: foundMafia ? foundMafia.targetSeat : last.targetSeat,
    text: textParts.join(' '),
    phraseIds,
  };
}


/**
 * Кэш матрицы подозрений (v0.18, Б-54): в бою ядро клонирует состояние на
 * каждый приказ, поэтому матрицу достаточно посчитать один раз на состояние,
 * а не на каждый вопрос бота в длинной партии. Ключ включает `seq`, длину
 * журнала и роли/жизнь игроков — правка состояния «на месте» (тесты) сбрасывает кэш.
 */
interface SuspicionCacheEntry {
  key: string;
  scores: Map<number, number>;
}

const suspicionCache = new WeakMap<GameState, SuspicionCacheEntry>();

function suspicionStateKey(state: GameState): string {
  let players = '';
  for (const player of state.players) {
    players += `${player.seat}${player.alive ? '1' : '0'},`;
  }
  return `${state.seq}|${state.log.length}|${players}`;
}

export function suspicionScores(state: GameState): Map<number, number> {
  const key = suspicionStateKey(state);
  const cached = suspicionCache.get(state);
  if (cached !== undefined && cached.key === key) {
    return new Map(cached.scores);
  }
  const computed = beliefScores(state);
  suspicionCache.set(state, { key, scores: computed });
  return new Map(computed);
}

/** Публичная оценка места в компактной проекции знаний бота (Б-54). */
export type BotKnowledgeClaim = 'sheriff' | 'doctor' | null;
export type BotKnowledgeCheck = 'mafia' | 'civilian' | null;

export interface BotKnowledgeSeat {
  seat: number;
  alive: boolean;
  /** Оценка подозрений по матрице Б-27. */
  suspicion: number;
  /** Публичное давление в текущем круге: выставления и обвинения против места. */
  pressure: number;
  /** Публично заявлял о роли шерифа или доктора. */
  claimed: BotKnowledgeClaim;
  /** Публичный результат проверки шерифа по месту. */
  checkedAs: BotKnowledgeCheck;
}

/**
 * Компактная проекция знаний ботов для длинных партий (v0.18, Б-54):
 * фиксированный размер O(число игроков), не зависящий от длины журнала.
 * Содержит только то, что боты знают о каждом месте: оценку подозрений,
 * давление текущего круга, публичные заявления о роли и проверки шерифа.
 */
export interface BotKnowledgeProjection {
  round: number;
  phase: Phase;
  /** Длина журнала, из которого построена проекция (диагностика). */
  sourceEvents: number;
  /** Число полей проекции: не растёт с длиной журнала. */
  size: number;
  seats: BotKnowledgeSeat[];
}

export function projectBotKnowledge(state: GameState): BotKnowledgeProjection {
  const scores = suspicionScores(state);
  const seats = new Map<number, BotKnowledgeSeat>();
  for (const player of state.players) {
    seats.set(player.seat, {
      seat: player.seat,
      alive: player.alive,
      suspicion: scores.get(player.seat) ?? 0,
      pressure: 0,
      claimed: null,
      checkedAs: null,
    });
  }
  for (const event of state.log) {
    if (event.visibility !== 'all') {
      continue;
    }
    if (event.type === 'nomination_cast' && event.round === state.round) {
      const targets = Array.isArray(event.payload.targetSeats) ? event.payload.targetSeats : [];
      for (const target of targets) {
        const item = typeof target === 'number' ? seats.get(target) : undefined;
        if (item) {
          item.pressure += 1;
        }
      }
      continue;
    }
    if (event.type !== 'player_speech') {
      continue;
    }
    const actorSeat = event.payload.seat;
    const actor = typeof actorSeat === 'number' ? seats.get(actorSeat) : undefined;
    const kind = event.payload.kind as SpeechKind;
    const targetSeat = event.payload.targetSeat;
    const target = typeof targetSeat === 'number' ? seats.get(targetSeat) : undefined;
    switch (kind) {
      case 'accuse_suspicious':
        if (target && event.round === state.round) {
          target.pressure += 1;
        }
        break;
      case 'sheriff_reveal':
      case 'sheriff_found_mafia':
      case 'sheriff_found_civilian':
        if (actor) {
          actor.claimed = 'sheriff';
        }
        if (kind === 'sheriff_found_mafia' && target) {
          target.checkedAs = 'mafia';
        } else if (kind === 'sheriff_found_civilian' && target) {
          target.checkedAs = 'civilian';
        }
        break;
      case 'doctor_reveal':
        if (actor) {
          actor.claimed = 'doctor';
        }
        break;
      default:
        break;
    }
  }
  return {
    round: state.round,
    phase: state.phase,
    sourceEvents: state.log.length,
    size: 2 + seats.size * 5,
    seats: [...seats.values()],
  };
}

/**
 * Выбор цели по матрице подозрений (Б-28): максимум (`max`) или минимум
 * (`min`) оценки; при равенстве — детерминированный выбор по `hash` от соли.
 */
export function pickBySuspicion(
  seats: readonly number[],
  scores: ReadonlyMap<number, number>,
  mode: 'max' | 'min',
  salt: string,
): number | null {
  let best: number | null = null;
  let bestScore = 0;
  let bestHash = 0;
  for (const seat of seats) {
    const score = scores.get(seat) ?? 0;
    const value = hash(`${salt}:${seat}`);
    const better =
      best === null ||
      (mode === 'max' ? score > bestScore : score < bestScore) ||
      (score === bestScore && value < bestHash);
    if (better) {
      best = seat;
      bestScore = score;
      bestHash = value;
    }
  }
  return best;
}

/** Виды публичных реплик — заявления о роли шерифа (Б-29). */
const SHERIFF_CLAIM_KINDS: ReadonlySet<string> = new Set([
  'sheriff_reveal',
  'sheriff_found_mafia',
  'sheriff_found_civilian',
]);

/**
 * Веса оценки угрозы для мафии (Б-32): доверие города (`−score`) плюс
 * раскрывшиеся положительные роли, подтверждённые шерифом мирные, поддержка
 * вскрытий, публичные обвинения/выставления против мафии и активность в повестке.
 */
export const THREAT_WEIGHTS = {
  revealedSheriff: 6,
  revealedDoctor: 5,
  clearedBySheriff: 2,
  supportReveal: 2,
  accuseMafia: 2,
  agendaAction: 1,
} as const;

/**
 * Вероятность, с которой доктор-бот лечит случайного допустимого игрока (Б-34),
 * чтобы его выбор не был предсказуем для мафии. Детерминированно по `hash`.
 */

/**
 * Доля мирных, верящих последнему слову изгнанного настоящего доктора (Б-37):
 * в следующем голосовании они меняют голос на того, кто активнее всех выставлял
 * и обвинял доктора. Детерминированно по `hash` партии, круга и бота.
 */

/** Автор публичной реплики из журнала: по `actorId`, иначе по месту `seat`. */
function speechActor(state: GameState, event: DomainEvent): GamePlayer | null {
  const actorId = event.payload.actorId;
  if (typeof actorId === 'string') {
    const byId = state.players.find((player) => player.id === actorId);
    if (byId) {
      return byId;
    }
  }
  const seat = event.payload.seat;
  if (typeof seat === 'number') {
    return state.players.find((player) => player.seat === seat) ?? null;
  }
  return null;
}

/**
 * Игроки, публично заявившие о роли шерифа, в порядке первого заявления:
 * живые заявители, а также выбывшие, успевшие раскрыться в последнем слове
 * (Б-37 — их последнее слово продолжает влиять на голоса города).
 */
export function sheriffClaimers(state: GameState): number[] {
  const seats: number[] = [];
  for (const event of state.log) {
    if (event.type !== 'player_speech' || event.visibility !== 'all') {
      continue;
    }
    if (!SHERIFF_CLAIM_KINDS.has(event.payload.kind as string)) {
      continue;
    }
    const actor = speechActor(state, event);
    if (!actor || (!actor.alive && event.phase !== 'last_word')) {
      continue;
    }
    if (!seats.includes(actor.seat)) {
      seats.push(actor.seat);
    }
  }
  return seats;
}

/**
 * Заявитель о шерифе, которому верит горожанин-бот (Б-18, Б-29).
 * Доверие зависит от доступных боту сведений и числа заявителей.
 */
export function trustedSheriffSeat(state: GameState, bot: GamePlayer): number | null {
  if (bot.role === 'sheriff') return null;
  const claimers = sheriffClaimers(state);
  const beliefs = mafiaBeliefs(state, bot);
  let best: number | null = null;
  let bestTrust = 0;
  for (const seat of claimers) {
    if (seat === bot.seat) continue;
    const trust = (1 - (beliefs.get(seat) ?? 0.5)) / Math.max(1, claimers.length);
    const draw = (hash(`${state.gameId}:${bot.id}:believe:${seat}`) >>> 0) / 4294967296;
    if (draw < trust && trust > bestTrust) {
      best = seat;
      bestTrust = trust;
    }
  }
  return best;
}

/** Последний живой игрок, которого этот заявитель о шерифе публично назвал мафией. */
export function sheriffAccusationSeat(state: GameState, sheriffSeat: number): number | null {
  for (let index = state.log.length - 1; index >= 0; index -= 1) {
    const event = state.log[index]!;
    if (
      event.type !== 'player_speech' ||
      event.visibility !== 'all' ||
      event.payload.kind !== 'sheriff_found_mafia'
    ) {
      continue;
    }
    const actor = speechActor(state, event);
    if (!actor || actor.seat !== sheriffSeat) {
      continue;
    }
    const report = publicSheriffReports(event.payload).find((item) => item.mafia &&
      state.players.some((player) => player.seat === item.target && player.alive));
    if (report) return report.target;
  }
  return null;
}

/** Места, которых этот заявитель о шерифе публично назвал мирными («проверка мирного»). */
export function sheriffClearedSeats(state: GameState, sheriffSeat: number): Set<number> {
  const cleared = new Set<number>();
  for (const event of state.log) {
    if (
      event.type !== 'player_speech' ||
      event.visibility !== 'all' ||
      !SHERIFF_CLAIM_KINDS.has(event.payload.kind as string)
    ) {
      continue;
    }
    const actor = speechActor(state, event);
    if (!actor || actor.seat !== sheriffSeat) {
      continue;
    }
    for (const report of publicSheriffReports(event.payload)) {
      if (!report.mafia) cleared.add(report.target);
    }
  }
  return cleared;
}

/**
 * Выбор цели дона по поведению (Б-33): наименьшая оценка матрицы, при равенстве —
 * наибольшая активность в повестке (публичные выставления и обвинения), затем `hash`.
 */
export function pickDonTarget(
  seats: readonly number[],
  scores: ReadonlyMap<number, number>,
  activity: ReadonlyMap<number, number>,
  salt: string,
): number | null {
  let best: number | null = null;
  let bestScore = 0;
  let bestActivity = 0;
  let bestHash = 0;
  for (const seat of seats) {
    const score = scores.get(seat) ?? 0;
    const active = activity.get(seat) ?? 0;
    const value = hash(`${salt}:${seat}`);
    const better =
      best === null ||
      score < bestScore ||
      (score === bestScore && active > bestActivity) ||
      (score === bestScore && active === bestActivity && value < bestHash);
    if (better) {
      best = seat;
      bestScore = score;
      bestActivity = active;
      bestHash = value;
    }
  }
  return best;
}

/**
 * Серверный движок встроенных ботов (§4.11.2): ночные ходы, голоса и реплики.
 * Ничего не хранит между тиками, кроме таймеров: все знания берутся из
 * состояния и журнала партии, поэтому переживает рестарт сервера.
 */
export class BotService {
  private readonly timers = new Map<string, Set<Timer>>();
  /** Очередь реплик (Б-42): в комнате не более одной запланированной реплики. */
  private readonly speechQueue = new Map<string, { timer: Timer; phaseId: string }>();
  /** Выставление кандидатов ботами: не переносится очередными репликами дня. */
  private readonly nominationQueue = new Map<string, { timer: Timer; phaseId: string }>();
  /** План дневных реплик на фазу: строится один раз, произносится по одной. */
  private readonly dayPlans = new Map<string, { phaseId: string; remaining: BotUtterance[] }>();
  /** Советы ботов ведущему в `votingMode='host'` (v0.17, Б-46, Б-47). */
  private readonly recommendations = new Map<
    string,
    { phaseId: string; items: HostActionRecommendation[] }
  >();
  private readonly dayAnnounceDelayMs: number;
  private readonly voteDelayMs: number;
  private readonly waitMarginMs: number;
  private readonly speechDelayMinMs: number;
  private readonly speechDelayMaxMs: number;
  private readonly speechVariant: 'auto' | SpeechVariant;
  private readonly silence: 'auto' | 'never';
  private readonly speechDurationMs: (phraseIds: readonly string[]) => number;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private unsubscribe: Array<() => void> = [];
  /** Этап 1.3: уже выступившие боты в знакомстве и дне (ключ хода). */
  private readonly greetingSpeakerKeys = new Map<string, string>();
  private readonly greetingDiscussionKeys = new Map<string, string>();
  private readonly dayTurnKeys = new Map<string, string>();

  constructor(
    private readonly gameService: GameService,
    options: BotServiceOptions = {},
  ) {
    this.dayAnnounceDelayMs = options.dayAnnounceDelayMs ?? 2000;
    this.voteDelayMs = options.voteDelayMs ?? 1500;
    this.waitMarginMs = options.waitMarginMs ?? 7000;
    this.speechDelayMinMs = options.speechDelayMinMs ?? 2000;
    this.speechDelayMaxMs = Math.max(
      this.speechDelayMinMs,
      options.speechDelayMaxMs ?? 5000,
    );
    this.speechVariant = options.speechVariant ?? 'auto';
    this.silence = options.silence ?? 'auto';
    this.speechDurationMs = options.speechDurationMs ?? (() => 0);
    this.now = options.now ?? Date.now;
    this.setTimer =
      options.setTimer ??
      ((callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref();
        return timer;
      });
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  }

  attach(): void {
    this.unsubscribe.push(
      this.gameService.onPhase((event) => {
        if (event.payload.phase === 'finished') {
          this.clearRoom(event.roomId);
          return;
        }
        this.kick(event.roomId);
      }),
    );
    this.unsubscribe.push(
      this.gameService.onNightAction((event) => {
        this.kick(event.roomId);
      }),
    );
  }

  dispose(): void {
    for (const roomId of new Set([
      ...this.timers.keys(),
      ...this.speechQueue.keys(),
      ...this.nominationQueue.keys(),
      ...this.dayPlans.keys(),
      ...this.recommendations.keys(),
    ])) {
      this.clearRoom(roomId);
    }
    for (const unsubscribe of this.unsubscribe) {
      unsubscribe();
    }
    this.unsubscribe = [];
  }

  /** Советы ботов ведущему для текущей подфазы (v0.17, Б-46, Б-47). */
  recommendationsFor(roomId: string): HostActionRecommendation[] {
    return [...(this.recommendations.get(roomId)?.items ?? [])];
  }

  /** Снимает таймеры и очереди комнаты, не трогая подписки (симулятор, v0.18, Б-53). */
  resetRoom(roomId: string): void {
    this.clearRoom(roomId);
  }

  /** Перепланировать действия ботов в комнате (вызывается на смену фазы и рестарт). */
  kick(roomId: string): void {
    this.clearTimers(roomId);
    // Советы пересчитываются на каждый вход в фазу, действие или смену состояния.
    this.recommendations.delete(roomId);
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      this.clearSpeechQueue(roomId);
      return;
    }
    const { state, code } = ctx;
    const bots = state.players.filter((player) => player.isBot);
    if (bots.length === 0) {
      this.clearSpeechQueue(roomId);
      return;
    }
    // Очередь реплик (Б-42) живёт только в day и vote_speech; при смене фазы снимается.
    const queuePhase = state.phase === 'day' || state.phase === 'vote_speech';
    const queued = this.speechQueue.get(roomId);
    if (queued && (!queuePhase || queued.phaseId !== state.phaseId)) {
      this.clearSpeechQueue(roomId);
    }
    const queuedNomination = this.nominationQueue.get(roomId);
    if (queuedNomination && (state.phase !== 'day' || queuedNomination.phaseId !== state.phaseId)) {
      this.clearNominationQueue(roomId);
    }
    const dayPlan = this.dayPlans.get(roomId);
    if (dayPlan && (state.phase !== 'day' || dayPlan.phaseId !== state.phaseId)) {
      this.dayPlans.delete(roomId);
    }
    const now = this.now();
    const deadline = state.deadlineAt;

    switch (state.phase) {
      case 'mafia_shot':
        if (state.settings.votingMode === 'host') {
          this.computeRecommendations(roomId, state);
        } else {
          this.planMafiaShot(roomId, code, state);
        }
        break;
      case 'don_check':
      case 'sheriff_check':
      case 'doctor_heal':
        if (state.settings.votingMode === 'host') {
          this.computeRecommendations(roomId, state);
        } else {
          this.schedule(roomId, 250, () => this.actNightRole(roomId, code));
        }
        break;
      case 'greeting': {
        // Этап 1.3 (Д-3): представление ботов по очереди и общее обсуждение.
        this.planGreeting(roomId, code, state);
        break;
      }
      case 'day': {
        if (state.settings.turnMode) {
          // Этап 1.3 (Д-5…Д-7): бот говорит и выставляет кандидатов на своём ходу.
          this.planDayTurn(roomId, code, state);
          break;
        }
        const pendingChecks = this.unannouncedSheriffChecks(state);
        // Б-36: мирные проверки шериф может отложить; объявляет, если нашёл
        // мафию, уже вскрывался или ему угрожает выставление.
        const revealChecks =
          pendingChecks.length > 0 && this.shouldAnnounceChecks(state, pendingChecks);
        const delay =
          deadline === null
            ? this.dayAnnounceDelayMs
            : Math.max(0, Math.min(this.dayAnnounceDelayMs, deadline - now - 500));
        if (revealChecks) {
          this.schedule(roomId, delay, () => this.speakDayFind(roomId, code));
        }
        // Боты выставляют кандидатов после того, как шериф успел объявить проверку.
        // Таймер выставления не снимается репликами дня (Б-42): иначе каждое
        // произнесённое слово отодвигало бы выставление.
        const announcementSpoken = this.phaseSpeeches(state).some(
          (item) =>
            item.kind === 'sheriff_found_mafia' ||
            item.kind === 'sheriff_found_civilian' ||
            item.kind === 'sheriff_reveal',
        );
        this.scheduleNomination(
          roomId,
          code,
          state,
          revealChecks ? delay + 80 : announcementSpoken ? 80 : delay,
        );
        // Дневные реплики (Б-22…Б-25, Б-40…Б-43): строгая очередь — следующая
        // реплика планируется только после предыдущей; пока шериф не объявил
        // проверки (revealChecks), очередь ждёт его доклад.
        if (!revealChecks) {
          this.planDaySpeech(roomId, code, state);
        } else {
          // Пока шериф не объявил проверки, план дня ждёт его доклада.
          this.clearSpeechQueue(roomId);
          this.dayPlans.delete(roomId);
        }
        break;
      }
      case 'vote': {
        if (state.settings.votingMode !== 'app' || !state.vote || state.vote.closed) {
          break;
        }
        const delay =
          deadline === null
            ? this.voteDelayMs
            : Math.max(0, Math.min(this.voteDelayMs, deadline - now - 500));
        this.schedule(roomId, delay, () => this.castBotVotes(roomId, code));
        break;
      }
      case 'defense':
      case 'last_word':
        this.schedule(roomId, 150, () => this.speakInSpeechPhase(roomId, code));
        break;
      case 'vote_speech': {
        this.schedule(roomId, 150, () => this.speakInSpeechPhase(roomId, code));
        const support = this.nextVoteSpeechSupport(state);
        if (support) {
          this.queueSpeech(roomId, code, state, support);
        }
        break;
      }
      default:
        break;
    }
  }

  // ----- знакомство и день по очереди (этап 1.3) -----

  /**
   * Д-1/Д-3: в знакомстве бот представляется, когда ему передали слово;
   * в общем обсуждении 1–2 бота могут высказать подозрение о другом игроке.
   */
  private planGreeting(roomId: string, code: string, state: GameState): void {
    const greeting = state.greeting;
    if (!greeting) {
      return;
    }
    if (greeting.mode === 'intro') {
      const speakerId = greeting.speakers[greeting.speakerIndex];
      const speaker = state.players.find((player) => player.id === speakerId);
      if (!speaker || !speaker.isBot || !speaker.alive) {
        return;
      }
      const key = `${state.phaseId}:${greeting.speakerIndex}`;
      if (this.greetingSpeakerKeys.get(roomId) === key) {
        return;
      }
      this.greetingSpeakerKeys.set(roomId, key);
      this.schedule(roomId, 900, () => {
        const fresh = this.gameService.botContext(roomId);
        if (
          !fresh ||
          fresh.state.phase !== 'greeting' ||
          fresh.state.greeting?.mode !== 'intro' ||
          fresh.state.greeting.speakerIndex !== greeting.speakerIndex
        ) {
          return;
        }
        const actor = fresh.state.players.find((player) => player.id === speaker.id);
        if (!actor || !actor.isBot || !actor.alive) {
          return;
        }
        // Голосом номер игрока объявляет событие `greeting:turn` (P14a + число);
        // реплика бота идёт текстом в ленту, чтобы не дублировать озвучку.
        const text = `Привет! Я игрок №${actor.seat}, ${actor.nick}. Приятно познакомиться!`;
        try {
          this.gameService.speak(roomId, code, actor.id, 'greeting_intro', null, text, []);
        } catch {
          // Фаза уже сменилась.
        }
      });
      return;
    }
    if (greeting.mode === 'discussion') {
      if (this.greetingDiscussionKeys.get(roomId) === state.phaseId) {
        return;
      }
      this.greetingDiscussionKeys.set(roomId, state.phaseId);
      const bots = state.players
        .filter((player) => player.isBot && player.alive)
        .map((player) => ({
          player,
          order: hash(`${state.phaseId}:greeting-discussion:${player.id}`),
        }))
        .sort((left, right) => left.order - right.order)
        .slice(0, 2)
        .map((entry) => entry.player);
      bots.forEach((bot, index) => {
        this.schedule(roomId, 1200 + index * 1800, () => {
          const fresh = this.gameService.botContext(roomId);
          if (
            !fresh ||
            fresh.state.phase !== 'greeting' ||
            fresh.state.greeting?.mode !== 'discussion'
          ) {
            return;
          }
          const actor = fresh.state.players.find(
            (player) => player.id === bot.id && player.alive,
          );
          if (!actor) {
            return;
          }
          const targetSeat = this.turnSuspicionTarget(fresh.state, actor);
          if (targetSeat === null) {
            return;
          }
          const script = speechScript(
            'accuse_suspicious',
            targetSeat,
            this.variantFor(fresh.state, actor, 'greeting_suspicion', targetSeat),
          );
          try {
            this.gameService.speak(
              roomId,
              code,
              actor.id,
              'greeting_suspicion',
              targetSeat,
              `После знакомства мне кажется подозрительным игрок №${targetSeat}. ${script.text}`,
              script.phraseIds,
            );
          } catch {
            // Фаза уже сменилась.
          }
        });
      });
    }
  }

  /** Д-5: самое подозрительное живое место по оценкам самого бота (без раскрытых положительных). */
  private turnSuspicionTarget(state: GameState, actor: GamePlayer): number | null {
    const alive = state.players
      .filter((player) => player.alive && player.id !== actor.id)
      .sort((left, right) => left.seat - right.seat);
    if (alive.length === 0) {
      return null;
    }
    const revealed = this.revealedPositiveSeats(state);
    const pool = alive.filter((player) => !revealed.has(player.seat)).map((player) => player.seat);
    const candidates = pool.length > 0 ? pool : alive.map((player) => player.seat);
    const scores = beliefScores(state, actor);
    return pickBySuspicion(
      candidates,
      scores,
      'max',
      `${state.phaseId}:${actor.id}:turn-suspicion`,
    );
  }

  /**
   * Д-5…Д-7: на своём ходу бот высказывается (подозрение и анализ, почему он так
   * думает), выставляет кандидатов; если он последний живой — сам переводит день
   * к оправданиям (или голосованию).
   */
  private planDayTurn(roomId: string, code: string, state: GameState): void {
    const turn = state.dayTurn;
    if (!turn) {
      return;
    }
    const speakerId = turn.speakers[turn.speakerIndex];
    const speaker = state.players.find((player) => player.id === speakerId);
    if (!speaker || !speaker.alive || !speaker.isBot) {
      return;
    }
    const key = `${state.phaseId}:${turn.speakerIndex}:${speaker.id}`;
    if (this.dayTurnKeys.get(roomId) === key) {
      return;
    }
    this.dayTurnKeys.set(roomId, key);
    this.schedule(roomId, 1200, () => {
      const ctx = this.gameService.botContext(roomId);
      if (!ctx || ctx.state.phase !== 'day' || !ctx.state.dayTurn) {
        return;
      }
      if (ctx.state.dayTurn.speakers[ctx.state.dayTurn.speakerIndex] !== speaker.id) {
        return;
      }
      const actor = ctx.state.players.find((player) => player.id === speaker.id);
      if (!actor || !actor.isBot || !actor.alive) {
        return;
      }
      const spoken = this.phaseSpeeches(ctx.state)
        .filter((item) => item.actorId === speaker.id)
        .map((item) => item.kind);
      // 1. Шериф-бот на своём ходу объявляет новые проверки (Б-14, Б-36).
      if (actor.role === 'sheriff') {
        const pending = this.unannouncedSheriffChecks(ctx.state);
        if (pending.length > 0 && this.shouldAnnounceChecks(ctx.state, pending)) {
          try {
            this.speakDayFind(roomId, code);
          } catch {
            // Фаза уже сменилась.
          }
        }
      }
      // 2. Реплики хода: подозрение (озвучивается) и анализ, почему он так думает.
      const afterSheriff = this.gameService.botContext(roomId);
      if (
        afterSheriff &&
        afterSheriff.state.phase === 'day' &&
        afterSheriff.state.dayTurn?.speakers[afterSheriff.state.dayTurn.speakerIndex] !== speaker.id
      ) {
        return;
      }
      let targetSeat: number | null = null;
      if (afterSheriff && afterSheriff.state.phase === 'day') {
        // Итог ночи: первый бот на своём ходу озвучивает, что случилось ночью,
        // а каждый бот упоминает это в своём анализе (этап 1.3.1).
        const morningEvent = [...afterSheriff.state.log]
          .reverse()
          .find((event) => event.type === 'morning_result' && event.round === afterSheriff.state.round);
        const killedSeat =
          morningEvent && typeof morningEvent.payload.killedSeat === 'number'
            ? morningEvent.payload.killedSeat
            : null;
        const phaseSpoken = this.phaseSpeeches(afterSheriff.state);
        const morningSpoken = phaseSpoken.some(
          (item) =>
            item.kind === 'morning_killed_news' ||
            item.kind === 'morning_lucky' ||
            item.kind === 'morning_quiet',
        );
        if (!morningSpoken) {
          const kind = killedSeat !== null ? 'morning_killed_news' : 'morning_quiet';
          const script = speechScript(
            kind,
            killedSeat,
            this.variantFor(afterSheriff.state, actor, kind, killedSeat),
          );
          try {
            this.gameService.speak(
              roomId,
              code,
              actor.id,
              kind,
              killedSeat,
              script.text,
              script.phraseIds,
            );
          } catch {
            // Реплика уже произнесена.
          }
        }
        const nightLine =
          killedSeat === null
            ? 'Этой ночью никто не погиб. '
            : `Этой ночью погиб игрок №${killedSeat}. `;
        targetSeat = this.turnSuspicionTarget(afterSheriff.state, actor);
        if (targetSeat !== null && !spoken.includes('accuse_suspicious')) {
          const script = speechScript(
            'accuse_suspicious',
            targetSeat,
            this.variantFor(afterSheriff.state, actor, 'accuse_suspicious', targetSeat),
          );
          try {
            this.gameService.speak(
              roomId,
              code,
              actor.id,
              'accuse_suspicious',
              targetSeat,
              script.text,
              script.phraseIds,
            );
          } catch {
            // Реплика уже произнесена.
          }
        }
        if (targetSeat !== null && !spoken.includes('analyze_suspicious')) {
          const reasons = [
            'он ведёт себя подозрительно и старается не привлекать внимания',
            'он слишком настойчиво обвиняет других, будто переводит подозрение',
            'его слова о роли звучат неубедительно',
            'он мало участвует в обсуждении и не называет своих подозреваемых',
          ];
          const reason =
            reasons[
              hash(`${afterSheriff.state.phaseId}:${actor.id}:analyze:${targetSeat}`) %
                reasons.length
            ]!;
          const text = `${nightLine}Я думаю, что игрок №${targetSeat} — мафия: ${reason}.`;
          try {
            this.gameService.speak(roomId, code, actor.id, 'analyze_suspicious', targetSeat, text, []);
          } catch {
            // Реплика уже произнесена.
          }
        } else if (targetSeat === null && !spoken.includes('analyze_suspicious')) {
          const text = `${nightLine}Пока я никого не подозреваю: буду слушать, что говорят другие.`;
          try {
            this.gameService.speak(roomId, code, actor.id, 'analyze_suspicious', null, text, []);
          } catch {
            // Реплика уже произнесена.
          }
        }
      }
      // 3. Выставление кандидатов на своём ходу.
      const beforeNomination = this.gameService.botContext(roomId);
      if (
        beforeNomination &&
        beforeNomination.state.phase === 'day' &&
        beforeNomination.state.dayTurn?.speakers[beforeNomination.state.dayTurn.speakerIndex] === speaker.id
      ) {
        if (!beforeNomination.state.nominations.some((item) => item.voterId === actor.id)) {
          const targets = this.nominationTargetsFor(beforeNomination.state, actor);
          try {
            this.gameService.nominate(roomId, code, actor.id, targets);
          } catch {
            // Фаза уже сменилась.
          }
        }
      }
      // 4. Если бот — последний живой в очереди, игра сама переходит к оправданиям (Д-7).
      const afterNomination = this.gameService.botContext(roomId);
      if (
        afterNomination &&
        afterNomination.state.phase === 'day' &&
        afterNomination.state.dayTurn &&
        afterNomination.state.dayTurn.speakers[afterNomination.state.dayTurn.speakerIndex] === speaker.id &&
        afterNomination.state.dayTurn.speakerIndex + 1 >= afterNomination.state.dayTurn.speakers.length
      ) {
        try {
          this.gameService.dayNext(roomId, code);
        } catch {
          // Фаза уже сменилась.
        }
      }
    });
  }

  // ----- ночь -----

  /**
   * Советы ведущему в `votingMode='host'` (v0.17, Б-46): боты не отправляют
   * ночные действия сами, а рекомендуют цель, которую выбрали бы по Б-10…Б-15,
   * Б-28, Б-32…Б-35. Уже сделавшие ход акторы в советы не попадают.
   */
  private computeRecommendations(roomId: string, state: GameState): void {
    const ctx = this.gameService.botContext(roomId);
    const kind = actionKindForPhase(state.phase);
    if (!ctx || !kind) {
      return;
    }
    const pending = ctx.pending;
    const actors = actorsForPhase(state, kind)
      .map((actorId) => state.players.find((player) => player.id === actorId))
      .filter((player): player is GamePlayer => player !== undefined && player.isBot && !pending.has(player.id));
    if (actors.length === 0) {
      return;
    }
    const alive = state.players
      .filter((player) => player.alive)
      .sort((left, right) => left.seat - right.seat);
    const action: HostActionAdviceAction =
      kind === 'mafia_shot' ? 'shoot' : kind === 'doctor_heal' ? 'heal' : 'check';
    const items: HostActionRecommendation[] = [];
    let sharedShot: number | null | undefined;
    for (const actor of actors) {
      let targetSeat: number | null;
      if (kind === 'mafia_shot') {
        if (sharedShot === undefined) {
          sharedShot = this.hostMafiaShotAdvice(state, alive, pending);
        }
        targetSeat = sharedShot;
      } else {
        targetSeat = this.pickNightTarget(state, kind, actor);
      }
      items.push({
        playerId: actor.id,
        seat: actor.seat,
        nick: actor.nick,
        action,
        targetSeat,
        text: hostAdviceText(actor.nick, action, targetSeat),
      });
    }
    this.recommendations.set(roomId, { phaseId: state.phaseId, items });
  }

  /**
   * Совет ботов-мафии ведущему (Б-10, Б-12, Б-32): известный шериф → цель,
   * выбранная живой мафией-человеком (если она уже сделала ход), иначе общая
   * цель по угрозам.
   */
  private hostMafiaShotAdvice(
    state: GameState,
    alive: readonly GamePlayer[],
    pending: ReadonlyMap<string, number | null>,
  ): number | null {
    const hintSeat = this.knownSheriffSeat(state);
    if (hintSeat !== null) {
      return hintSeat;
    }
    const humanMafia = alive.find((player) => !player.isBot && isMafiaRole(player.role));
    if (humanMafia && pending.has(humanMafia.id)) {
      const humanTarget = pending.get(humanMafia.id) ?? null;
      if (humanTarget !== null) {
        return humanTarget;
      }
    }
    return this.commonShotTarget(state);
  }

  private planMafiaShot(roomId: string, code: string, state: GameState): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      return;
    }
    const alive = state.players.filter((player) => player.alive);
    const bots = alive.filter((player) => player.isBot && isMafiaRole(player.role));
    if (bots.length === 0) {
      return;
    }
    const pendingTargets = ctx.pending;
    const hintSeat = this.knownSheriffSeat(state);
    if (hintSeat !== null) {
      // Б-12: дон нашёл шерифа — вся мафия стреляет в него, не дожидаясь человека.
      this.submitShot(roomId, code, state, bots, hintSeat);
      return;
    }
    const humanMafia = alive.find((player) => !player.isBot && isMafiaRole(player.role));
    if (humanMafia) {
      const humanActed = pendingTargets.has(humanMafia.id);
      if (humanActed) {
        const humanTarget = pendingTargets.get(humanMafia.id) ?? null;
        const target = humanTarget ?? this.commonShotTarget(state);
        this.submitShot(roomId, code, state, bots, target);
        return;
      }
      // Б-10: ждём выбор человека; если он не успевает — забираем инициативу.
      const deadline = state.deadlineAt ?? 0;
      const delay = Math.max(0, deadline - this.now() - this.waitMarginMs);
      this.schedule(roomId, delay, () => {
        const fresh = this.gameService.botContext(roomId);
        if (!fresh || fresh.state.phase !== 'mafia_shot' || fresh.state.phaseId !== state.phaseId) {
          return;
        }
        const freshBots = fresh.state.players.filter(
          (player) => player.alive && player.isBot && isMafiaRole(player.role),
        );
        this.submitShot(roomId, code, fresh.state, freshBots, this.commonShotTarget(fresh.state));
      });
      return;
    }
    this.submitShot(roomId, code, state, bots, this.commonShotTarget(state));
  }

  private submitShot(
    roomId: string,
    code: string,
    state: GameState,
    bots: readonly GamePlayer[],
    targetSeat: number | null,
  ): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx || ctx.state.phaseId !== state.phaseId) {
      return;
    }
    for (const bot of bots) {
      if (ctx.pending.has(bot.id)) {
        continue;
      }
      try {
        this.gameService.submitNightAction(roomId, code, bot.id, state.phaseId, targetSeat);
      } catch {
        // Подфаза уже закрыта или выбор отклонён — следующий тик пересчитает.
      }
    }
  }

  /** Общая цель ботов-мафии без подсказки дона: самый опасный для мафии горожанин (Б-28). */
  private commonShotTarget(state: GameState): number | null {
    const targets = state.players
      .filter((player) => player.alive && !isMafiaRole(player.role))
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    if (targets.length === 0) {
      return null;
    }
    const threats = this.mafiaThreatScores(state, suspicionScores(state));
    return pickBySuspicion(targets, threats, 'max', `${state.phaseId}:shot`);
  }

  /**
   * Оценка угрозы для мафии (Б-32): доверие города (низкое подозрение),
   * раскрывшиеся шериф/доктор, подтверждённые шерифом мирные, поддержка
   * вскрытий, публичные обвинения/выставления против мафии и лидеры повестки
   * (активные в прошедшем дне выставления и обвинения). По ней мафия выбирает
   * ночную жертву.
   */
  private mafiaThreatScores(
    state: GameState,
    scores: ReadonlyMap<number, number>,
  ): Map<number, number> {
    const threat = new Map<number, number>();
    for (const player of state.players) {
      const suspicion = scores.get(player.seat) ?? 0;
      threat.set(player.seat, 2 / (1 + Math.exp(suspicion)));
    }
    const addThreat = (seat: number, delta: number): void => {
      if (threat.has(seat)) {
        threat.set(seat, threat.get(seat)! + delta);
      }
    };
    const isMafiaSeat = (seat: number): boolean => this.isMafiaSeat(state, seat);
    // Ночь идёт в круге R+1, прошедший день — круг R: его повестка и есть «лидеры».
    const agendaRound = state.round - 1;
    for (const event of state.log) {
      if (event.visibility !== 'all') {
        continue;
      }
      if (event.type === 'player_speech') {
        const actor = speechActor(state, event);
        if (!actor) {
          continue;
        }
        const kind = event.payload.kind;
        if (SHERIFF_CLAIM_KINDS.has(kind as string)) {
          addThreat(actor.seat, THREAT_WEIGHTS.revealedSheriff);
        } else if (kind === 'doctor_reveal') {
          addThreat(actor.seat, THREAT_WEIGHTS.revealedDoctor);
        } else if (kind === 'support_sheriff' || kind === 'support_doctor') {
          addThreat(actor.seat, THREAT_WEIGHTS.supportReveal);
        }
        const target = event.payload.targetSeat;
        if (typeof target === 'number' && isMafiaSeat(target)) {
          if (kind === 'sheriff_found_mafia' || kind === 'accuse_suspicious') {
            addThreat(actor.seat, THREAT_WEIGHTS.accuseMafia);
          }
        }
        // «Подтверждённый мирный»: проверка мирного настоящим шерифом.
        if (
          kind === 'sheriff_found_civilian' &&
          typeof target === 'number'
        ) {
          addThreat(target, THREAT_WEIGHTS.clearedBySheriff);
        }
        // Лидер повестки: обвинял в прошедшем дне.
        if (kind === 'accuse_suspicious' && event.round === agendaRound) {
          addThreat(actor.seat, THREAT_WEIGHTS.agendaAction);
        }
      } else if (event.type === 'nomination_cast') {
        const actorSeat = event.payload.actorSeat;
        const targets = Array.isArray(event.payload.targetSeats) ? event.payload.targetSeats : [];
        if (typeof actorSeat !== 'number') {
          continue;
        }
        if (targets.some((target) => typeof target === 'number' && isMafiaSeat(target))) {
          addThreat(actorSeat, THREAT_WEIGHTS.accuseMafia);
        }
        if (event.round === agendaRound) {
          addThreat(actorSeat, THREAT_WEIGHTS.agendaAction);
        }
      }
    }
    return threat;
  }

  /** Активность в повестке (Б-32, Б-33): публичные выставления и обвинения игрока. */
  private agendaActivity(state: GameState): Map<number, number> {
    const activity = new Map<number, number>();
    const bump = (seat: number): void => {
      activity.set(seat, (activity.get(seat) ?? 0) + 1);
    };
    for (const event of state.log) {
      if (event.visibility !== 'all') {
        continue;
      }
      if (event.type === 'nomination_cast') {
        const actorSeat = event.payload.actorSeat;
        if (typeof actorSeat === 'number') {
          bump(actorSeat);
        }
      } else if (
        event.type === 'player_speech' &&
        event.payload.kind === 'accuse_suspicious'
      ) {
        const actor = speechActor(state, event);
        if (actor) {
          bump(actor.seat);
        }
      }
    }
    return activity;
  }

  /**
   * Публичное давление на игрока в круге `roundNo` (по умолчанию текущем):
   * выставления против него (`nomination_cast`) и обвинения (`accuse_suspicious`).
   * Используется мафией при голосовании (Б-30) и шерифом при выборе проверки
   * на следующую ночь (Б-35, прошедший день).
   */
  private publicPressure(state: GameState, roundNo = state.round): Map<number, number> {
    const pressure = new Map<number, number>();
    const bump = (seat: number): void => {
      pressure.set(seat, (pressure.get(seat) ?? 0) + 1);
    };
    for (const event of state.log) {
      if (event.visibility !== 'all') {
        continue;
      }
      if (event.type === 'nomination_cast') {
        const eventRound =
          typeof event.payload.roundNo === 'number' ? event.payload.roundNo : event.round;
        if (eventRound !== roundNo) {
          continue;
        }
        const targets = Array.isArray(event.payload.targetSeats) ? event.payload.targetSeats : [];
        for (const target of targets) {
          if (typeof target === 'number') {
            bump(target);
          }
        }
      } else if (
        event.type === 'player_speech' &&
        event.payload.kind === 'accuse_suspicious' &&
        event.round === roundNo
      ) {
        const target = event.payload.targetSeat;
        if (typeof target === 'number') {
          bump(target);
        }
      }
    }
    return pressure;
  }

  /**
   * Обречённые союзники-мафиози (Б-31): живой мафиози, которого публично назвал
   * мафией настоящий шериф или которого в текущем дне выставили не менее двух
   * горожан (не-мафия). Такого союзника мафия не защищает, а «сдаёт».
   */
  private doomedMafiaSeats(state: GameState): Set<number> {
    const doomed = new Set<number>();
    const accusedBySheriff = new Set<number>();
    for (const event of state.log) {
      if (
        event.type !== 'player_speech' ||
        event.visibility !== 'all' ||
        event.payload.kind !== 'sheriff_found_mafia'
      ) {
        continue;
      }
      const actor = speechActor(state, event);
      const seat = event.payload.targetSeat;
      if (actor && SHERIFF_CLAIM_KINDS.has(event.payload.kind as string) && typeof seat === 'number') {
        accusedBySheriff.add(seat);
      }
    }
    // Выставления текущего дня — из журнала (в `vote` state.nominations уже очищен).
    const lastByActor = new Map<number, number[]>();
    for (const event of state.log) {
      if (event.type !== 'nomination_cast' || event.visibility !== 'all') {
        continue;
      }
      const roundNo =
        typeof event.payload.roundNo === 'number' ? event.payload.roundNo : event.round;
      if (roundNo !== state.round) {
        continue;
      }
      const actorSeat = event.payload.actorSeat;
      if (typeof actorSeat !== 'number') {
        continue;
      }
      const targets = Array.isArray(event.payload.targetSeats) ? event.payload.targetSeats : [];
      lastByActor.set(
        actorSeat,
        targets.filter((target): target is number => typeof target === 'number'),
      );
    }
    const townieNominations = new Map<number, number>();
    for (const [actorSeat, targetSeats] of lastByActor) {
      if (this.isMafiaSeat(state, actorSeat)) {
        continue;
      }
      for (const target of targetSeats) {
        if (this.isMafiaSeat(state, target)) {
          townieNominations.set(target, (townieNominations.get(target) ?? 0) + 1);
        }
      }
    }
    for (const player of state.players) {
      if (!player.alive || !isMafiaRole(player.role)) {
        continue;
      }
      if (
        accusedBySheriff.has(player.seat) ||
        (townieNominations.get(player.seat) ?? 0) >= 2
      ) {
        doomed.add(player.seat);
      }
    }
    return doomed;
  }

  private actNightRole(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      return;
    }
    const { state } = ctx;
    const kindMap: Record<string, 'don_check' | 'sheriff_check' | 'doctor_heal'> = {
      don_check: 'don_check',
      sheriff_check: 'sheriff_check',
      doctor_heal: 'doctor_heal',
    };
    const kind = kindMap[state.phase];
    if (!kind) {
      return;
    }
    for (const actorId of actorsForPhase(state, kind)) {
      const actor = state.players.find((player) => player.id === actorId);
      if (!actor || !actor.isBot || !actor.alive || ctx.pending.has(actorId)) {
        continue;
      }
      const targetSeat = this.pickNightTarget(state, kind, actor);
      try {
        this.gameService.submitNightAction(roomId, code, actor.id, state.phaseId, targetSeat);
      } catch {
        // Действие уже отправлено или подфаза закрыта.
      }
    }
  }

  private pickNightTarget(
    state: GameState,
    kind: 'don_check' | 'sheriff_check' | 'doctor_heal',
    actor: GamePlayer,
  ): number | null {
    const alive = state.players
      .filter((player) => player.alive)
      .sort((left, right) => left.seat - right.seat);
    const scores = beliefScores(state, actor);
    if (kind === 'doctor_heal') {
      return this.doctorHealTarget(state, actor);
    }
    const checkKind = kind === 'don_check' ? 'don_check' : 'sheriff_check';
    const checked = new Set(this.checkHistory(state, checkKind).map((record) => record.targetSeat));
    // Дон знает свою команду и ищет шерифа среди горожан; шериф проверяет любого, кроме себя.
    const candidates = alive.filter(
      (player) =>
        player.seat !== actor.seat && (kind !== 'don_check' || !isMafiaRole(player.role)),
    );
    const fresh = candidates.filter((player) => !checked.has(player.seat));
    const pool = (fresh.length > 0 ? fresh : candidates).map((player) => player.seat);
    if (pool.length === 0) {
      return null;
    }
    if (kind === 'don_check') {
      // Дон ищет шерифа по поведению (Б-33): доверие по матрице + активность в повестке.
      return pickDonTarget(
        pool,
        scores,
        this.agendaActivity(state),
        `${state.phaseId}:${kind}:${actor.seat}`,
      );
    }
    // Массовое давление может создавать мафия. При близких оценках
    // выгоднее проверить менее изученного игрока.
    const pressure = this.publicPressure(state, state.round - 1);
    const adjusted = new Map(scores);
    for (const seat of pool) {
      adjusted.set(seat, (scores.get(seat) ?? 0) - Math.min(4, pressure.get(seat) ?? 0) * 0.15);
    }
    return pickBySuspicion(pool, adjusted, 'max', `${state.phaseId}:${kind}:${actor.seat}`);
  }

  /**
   * Доктор выбирает допустимую цель по риску нападения, учитывая публичные
   * заявления и собственное раскрытие. Повторное лечение запрещено правилами.
   */
  private doctorHealTarget(state: GameState, actor: GamePlayer): number | null {
    const alive = state.players
      .filter((player) => player.alive)
      .sort((left, right) => left.seat - right.seat);
    const forbiddenSeat = this.forbiddenHealSeat(state);
    const candidates = alive.filter((player) => player.seat !== forbiddenSeat);
    if (candidates.length === 0) {
      return null;
    }
    const threats = this.healThreatScores(state, beliefScores(state, actor));
    const beliefs = mafiaBeliefs(state, actor);
    // Мафия часто атакует публичных заявителей. Вероятность принадлежности
    // городу ограничивает риск лечения ложного шерифа.
    for (const seat of sheriffClaimers(state)) {
      threats.set(seat, (threats.get(seat) ?? 0) + 5 * (1 - (beliefs.get(seat) ?? 0.5)));
    }
    if (this.doctorRevealed(state, actor)) threats.set(actor.seat, (threats.get(actor.seat) ?? 0) + 5);
    return pickBySuspicion(
      candidates.map((player) => player.seat),
      threats,
      'max',
      `${state.phaseId}:doc:${actor.seat}`,
    );
  }

  /** Доктор публично вскрылся (`doctor_reveal`) — мафия будет целиться в него (Б-34). */
  private doctorRevealed(state: GameState, doctor: GamePlayer): boolean {
    return state.log.some((event) => {
      if (event.type !== 'player_speech' || event.payload.kind !== 'doctor_reveal') {
        return false;
      }
      const actor = speechActor(state, event);
      return actor !== null && actor.seat === doctor.seat;
    });
  }

  /**
   * Публичная оценка «вероятная следующая жертва мафии» для доктора (Б-34):
   * доверие города (−score, Б-27), подтверждённый настоящим шерифом мирный
   * (+2), активность в повестке прошедшего дня (+1 за каждое обвинение или
   * выставление). Знания о ролях живых игроков не используются.
   */
  private healThreatScores(
    state: GameState,
    scores: ReadonlyMap<number, number>,
  ): Map<number, number> {
    const threat = new Map<number, number>();
    for (const player of state.players) {
      threat.set(player.seat, 2 / (1 + Math.exp(scores.get(player.seat) ?? 0)));
    }
    const addThreat = (seat: number, delta: number): void => {
      if (threat.has(seat)) {
        threat.set(seat, threat.get(seat)! + delta);
      }
    };
    const agendaRound = state.round - 1;
    for (const event of state.log) {
      if (event.visibility !== 'all') {
        continue;
      }
      if (event.type === 'player_speech') {
        const actor = speechActor(state, event);
        if (!actor) {
          continue;
        }
        const kind = event.payload.kind;
        const target = event.payload.targetSeat;
        if (kind === 'sheriff_found_civilian' && typeof target === 'number') addThreat(target, 0.3);
        if (kind === 'accuse_suspicious' && event.round === agendaRound) {
          addThreat(actor.seat, THREAT_WEIGHTS.agendaAction);
        }
      } else if (event.type === 'nomination_cast') {
        const actorSeat = event.payload.actorSeat;
        if (typeof actorSeat === 'number' && event.round === agendaRound) {
          addThreat(actorSeat, THREAT_WEIGHTS.agendaAction);
        }
      }
    }
    return threat;
  }

  // ----- день и речи -----

  /**
   * Проверки шерифа, о которых он ещё публично не сообщал (любой результат —
   * и мафия, и мирный). Уже объявленные распознаются по `phraseIds` реплик
   * (`P26/P35` + `nNN` + `P27/P28`), поэтому повторного объявления нет.
   */
  private unannouncedSheriffChecks(state: GameState): CheckRecord[] {
    const sheriff = state.players.find((player) => player.role === 'sheriff');
    if (!sheriff || !sheriff.isBot || !sheriff.alive) {
      return [];
    }
    const announced = new Set<string>();
    const key = (seat: number, answer: string): string => `${seat}:${answer}`;
    for (const event of state.log) {
      if (event.type !== 'player_speech' || event.payload.actorId !== sheriff.id) {
        continue;
      }
      if (
        event.payload.kind !== 'sheriff_found_mafia' &&
        event.payload.kind !== 'sheriff_found_civilian'
      ) {
        continue;
      }
      const phraseIds = Array.isArray(event.payload.phraseIds)
        ? (event.payload.phraseIds as unknown[]).filter((id): id is string => typeof id === 'string')
        : [];
      let parsed = 0;
      for (let index = 0; index < phraseIds.length; index += 1) {
        const token = phraseIds[index];
        // Классическая (P26/P35 + nNN + P27/P28) и альтернативная
        // (P47/P48 + nNN + P49/P50) формулировки отчёта (Б-41).
        const prefix = token === 'P26' || token === 'P35' || token === 'P47' || token === 'P48';
        if (prefix && index + 2 < phraseIds.length) {
          const seatMatch = /^n(\d+)$/.exec(phraseIds[index + 1] ?? '');
          const verdict = phraseIds[index + 2];
          if (seatMatch && (verdict === 'P27' || verdict === 'P28' || verdict === 'P49' || verdict === 'P50')) {
            const mafia = verdict === 'P27' || verdict === 'P49';
            announced.add(key(Number(seatMatch[1]), mafia ? 'mafia' : 'civilian'));
            parsed += 1;
            index += 2;
          }
        }
      }
      if (parsed === 0 && typeof event.payload.targetSeat === 'number') {
        announced.add(
          key(
            event.payload.targetSeat,
            event.payload.kind === 'sheriff_found_mafia' ? 'mafia' : 'civilian',
          ),
        );
      }
    }
    const pending: CheckRecord[] = [];
    const seen = new Set<string>();
    for (const record of this.checkHistory(state, 'sheriff_check')) {
      if (record.answer !== 'mafia' && record.answer !== 'civilian') {
        continue;
      }
      if (!state.players.some((player) => player.seat === record.targetSeat)) {
        continue;
      }
      const recordKey = key(record.targetSeat, record.answer);
      if (announced.has(recordKey) || seen.has(recordKey)) {
        continue;
      }
      seen.add(recordKey);
      pending.push(record);
    }
    return pending;
  }

  private speakDayFind(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx || ctx.state.phase !== 'day') {
      return;
    }
    const { state } = ctx;
    const sheriff = state.players.find(
      (player) => player.role === 'sheriff' && player.isBot && player.alive,
    );
    if (!sheriff) {
      return;
    }
    const pending = this.unannouncedSheriffChecks(state);
    if (pending.length === 0 || !this.shouldAnnounceChecks(state, pending)) {
      return;
    }
    // Днём шериф объявляет новые проверки: и найденную мафию, и мирного.
    const variant = this.variantFor(
      state,
      sheriff,
      'sheriff_found_mafia',
      pending.at(-1)?.targetSeat ?? null,
    );
    const script = sheriffReportScript(pending, variant);
    this.speak(roomId, code, state, sheriff, script.kind, script.targetSeat, script);
    // Шериф договорил — очередь дневных реплик продолжается (в production kick
    // приходит и через onPhase, повторный вызов безопасен).
    this.kick(roomId);
  }

  /**
   * Пора ли шерифу-боту объявлять накопившиеся проверки (Б-36):
   * - есть найденная мафия — объявляет сразу (Б-14);
   * - шериф уже вскрывался — объявляет каждую новую проверку;
   * - угроза выставления: шериф уже в кандидатах, его выставляли или обвиняли
   *   в текущем круге, либо кто-то из ботов планирует выставить его сегодня.
   * Иначе мирные проверки откладываются (шериф молчит).
   */
  private shouldAnnounceChecks(state: GameState, pending: CheckRecord[]): boolean {
    if (pending.length === 0) {
      return false;
    }
    if (pending.some((record) => record.answer === 'mafia')) {
      return true;
    }
    const sheriff = state.players.find(
      (player) => player.role === 'sheriff' && player.isBot && player.alive,
    );
    if (!sheriff) {
      return false;
    }
    const revealed = state.log.some((event) => {
      if (event.type !== 'player_speech' || event.payload.actorId !== sheriff.id) {
        return false;
      }
      const kind = event.payload.kind;
      return (
        kind === 'sheriff_reveal' ||
        kind === 'sheriff_found_mafia' ||
        kind === 'sheriff_found_civilian'
      );
    });
    if (revealed) {
      return true;
    }
    if (
      state.nominations.some((nomination) => nomination.targetIds.includes(sheriff.id)) ||
      (this.publicPressure(state).get(sheriff.seat) ?? 0) > 0
    ) {
      return true;
    }
    const townieTargets = this.townieAccusationTargets(state);
    for (const bot of state.players) {
      if (!bot.isBot || !bot.alive || bot.id === sheriff.id) {
        continue;
      }
      if (bot.role === 'civilian' || bot.role === 'doctor') {
        if (townieTargets.get(bot.id) === sheriff.seat) {
          return true;
        }
      } else if (isMafiaRole(bot.role)) {
        if (this.mafiaAccusationTarget(state, bot) === sheriff.seat) {
          return true;
        }
      }
    }
    return false;
  }

  /** Реплики текущей фазы из журнала: кто, что и о ком уже сказал. */
  private phaseSpeeches(state: GameState): Array<{
    actorId: string;
    kind: SpeechKind;
    targetSeat: number | null;
  }> {
    const start = state.log.map((event) => event.type).lastIndexOf('phase_changed');
    return state.log
      .slice(start + 1)
      .filter((event) => event.type === 'player_speech')
      .map((event) => ({
        actorId: typeof event.payload.actorId === 'string' ? event.payload.actorId : '',
        kind: event.payload.kind as SpeechKind,
        targetSeat:
          typeof event.payload.targetSeat === 'number' ? event.payload.targetSeat : null,
      }));
  }

  /**
   * Детерминированная задержка реплики (Б-22, Б-40, Б-45): базовый диапазон
   * 2–5 с, профиль бота сужает его (новичок — медленнее, агрессор — быстрее).
   */
  private speechDelay(state: GameState, utterance: BotUtterance): number {
    const speaker = state.players.find((player) => player.id === utterance.actorId);
    const profile = speaker ? botProfileOf(speaker) : 'analyst';
    const range = speechDelayRange(profile, this.speechDelayMinMs, this.speechDelayMaxMs);
    const span = range.max - range.min;
    const offset =
      span === 0
        ? 0
        : hash(`${state.phaseId}:${utterance.actorId}:${utterance.kind}:delay`) % (span + 1);
    return range.min + offset;
  }

  /**
   * Очередь дневных реплик (Б-42): в фазе запланирована не более одной реплики,
   * следующая планируется после фактического произнесения предыдущей.
   */
  private planDaySpeech(roomId: string, code: string, state: GameState): void {
    const existing = this.speechQueue.get(roomId);
    if (existing && existing.phaseId === state.phaseId) {
      return;
    }
    const spoken = this.phaseSpeeches(state);
    const spokenKeys = new Set(spoken.map((item) => `${item.actorId}:${item.kind}`));
    // План дня строится целиком один раз (как в Б-22…Б-25), а очередь
    // произносит его по одной реплике: пересчёт после каждой реплики менял бы
    // выбор ботов (например, утреннюю реакцию говорили бы все по кругу).
    const fresh = (): BotUtterance[] =>
      this.buildDayUtterances(state).filter(
        (utterance) =>
          !spokenKeys.has(`${utterance.actorId}:${utterance.kind}`) &&
          !this.isSilent(state, utterance),
      );
    let plan = this.dayPlans.get(roomId);
    if (!plan || plan.phaseId !== state.phaseId) {
      const built = fresh();
      plan = { phaseId: state.phaseId, remaining: built.slice(1) };
      if (built.length === 0) {
        return;
      }
      this.dayPlans.set(roomId, plan);
      this.queueSpeech(roomId, code, state, built[0]!);
      return;
    }
    let next = plan.remaining.shift();
    if (!next) {
      // План исчерпан, но в фазе могли появиться новые поводы (человек выставил
      // кандидата, шериф вскрылся) — достраиваем по актуальному состоянию.
      const built = fresh();
      if (built.length === 0) {
        this.dayPlans.delete(roomId);
        return;
      }
      plan = { phaseId: state.phaseId, remaining: built.slice(1) };
      this.dayPlans.set(roomId, plan);
      next = built[0]!;
    }
    this.queueSpeech(roomId, code, state, next);
  }

  /** Ставит реплику в очередь комнаты (Б-42); одна очередь — одна реплика. */
  private queueSpeech(
    roomId: string,
    code: string,
    state: GameState,
    utterance: BotUtterance,
  ): void {
    const existing = this.speechQueue.get(roomId);
    if (existing) {
      if (existing.phaseId === state.phaseId) {
        return;
      }
      this.clearSpeechQueue(roomId);
    }
    const delay = this.queueDelay(state, utterance);
    const timer = this.setTimer(() => {
      const entry = this.speechQueue.get(roomId);
      if (entry && entry.timer === timer) {
        this.speechQueue.delete(roomId);
      }
      try {
        this.speakUtterance(roomId, code, state.phaseId, utterance);
      } catch {
        // Ошибка бота не должна ронять сервер.
      }
    }, Math.max(0, delay));
    this.speechQueue.set(roomId, { timer, phaseId: state.phaseId });
  }

  /**
   * Пауза перед репликой в очереди: задержка профиля (2–5 с) плюс остаток
   * озвучки предыдущей реплики фазы, чтобы реплики не накладывались (Б-42).
   */
  private queueDelay(state: GameState, utterance: BotUtterance): number {
    const base = this.speechDelay(state, utterance);
    const phaseStart = state.log.map((event) => event.type).lastIndexOf('phase_changed');
    let lastSpeech: DomainEvent | null = null;
    for (let index = state.log.length - 1; index > phaseStart; index -= 1) {
      if (state.log[index]!.type === 'player_speech') {
        lastSpeech = state.log[index]!;
        break;
      }
    }
    if (!lastSpeech) {
      return base;
    }
    const rawIds = lastSpeech.payload.phraseIds;
    const ids = Array.isArray(rawIds)
      ? rawIds.filter((id): id is string => typeof id === 'string')
      : [];
    const duration = ids.length > 0 ? this.speechDurationMs(ids) : 0;
    if (duration <= 0) {
      return base;
    }
    const at = typeof lastSpeech.payload.at === 'number' ? lastSpeech.payload.at : null;
    const elapsed = at === null ? 0 : Math.max(0, this.now() - at);
    return base + Math.max(0, duration - elapsed);
  }

  /** Правило «иногда молчит» (Б-43): только для не-ролевых реплик. */
  private isSilent(state: GameState, utterance: BotUtterance): boolean {
    if (this.silence === 'never') {
      return false;
    }
    const speaker = state.players.find((player) => player.id === utterance.actorId);
    if (!speaker || !speaker.isBot) {
      return false;
    }
    return shouldBotStaySilent(state, speaker, utterance.kind, utterance.targetSeat);
  }

  private speakUtterance(
    roomId: string,
    code: string,
    phaseId: string,
    utterance: BotUtterance,
  ): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx || ctx.state.phaseId !== phaseId) {
      return;
    }
    const speaker = ctx.state.players.find((player) => player.id === utterance.actorId);
    if (!speaker || !speaker.isBot || !speaker.alive) {
      return;
    }
    if (ctx.state.phase !== 'day' && ctx.state.phase !== 'vote_speech') {
      return;
    }
    this.speak(roomId, code, ctx.state, speaker, utterance.kind, utterance.targetSeat);
    // В production GameService.speak уже вызывает kick через onPhase; повторный
    // kick безопасен (очередь с той же фазой не пересоздаётся), а в тестах с
    // fakeGame именно он запускает следующую реплику очереди.
    this.kick(roomId);
  }

  /**
   * План дневных реплик (Б-22…Б-25): утренние реакции, обвинения горожан,
   * защита мафией выставленного союзника и перевод подозрения на горожанина.
   * Уже произнесённое (по журналу фазы) не повторяется; у бота не более 2 реплик.
   */
  private buildDayUtterances(state: GameState): BotUtterance[] {
    const spoken = this.phaseSpeeches(state);
    const spokenKeys = new Set(spoken.map((item) => `${item.actorId}:${item.kind}`));
    const counts = new Map<string, number>();
    for (const item of spoken) {
      counts.set(item.actorId, (counts.get(item.actorId) ?? 0) + 1);
    }
    const plan: BotUtterance[] = [];
    const canSpeak = (actorId: string, kind: SpeechKind): boolean =>
      !spokenKeys.has(`${actorId}:${kind}`) && (counts.get(actorId) ?? 0) < 2;
    const add = (actorId: string, kind: SpeechKind, targetSeat: number | null): boolean => {
      if (!canSpeak(actorId, kind)) {
        return false;
      }
      plan.push({ actorId, kind, targetSeat });
      spokenKeys.add(`${actorId}:${kind}`);
      counts.set(actorId, (counts.get(actorId) ?? 0) + 1);
      return true;
    };

    // 1. Реакция на утренние новости (Б-23).
    const morning = [...state.log]
      .reverse()
      .find((event) => event.type === 'morning_result' && event.round === state.round);
    // Утренняя реакция — одна на день: если кто-то уже отреагировал (или план
    // достраивается после реплики), блок не повторяем для других ботов.
    const morningDone = spoken.some(
      (item) =>
        item.kind === 'morning_killed_news' ||
        item.kind === 'morning_lucky' ||
        item.kind === 'morning_quiet',
    );
    if (morning && !morningDone) {
      const killedSeat =
        typeof morning.payload.killedSeat === 'number' ? morning.payload.killedSeat : null;
      const aliveBots = state.players.filter((player) => player.isBot && player.alive);
      const ordered = (salt: string): GamePlayer[] =>
        [...aliveBots].sort(
          (left, right) =>
            hash(`${state.gameId}:${state.round}:${salt}:${left.id}`) -
            hash(`${state.gameId}:${state.round}:${salt}:${right.id}`),
        );
      if (killedSeat !== null) {
        const newsSpeaker = ordered('morning-news').find(
          (player) => !isMafiaRole(player.role) && canSpeak(player.id, 'morning_killed_news'),
        );
        if (newsSpeaker && add(newsSpeaker.id, 'morning_killed_news', killedSeat)) {
          const lucky = ordered('morning-lucky').find(
            (player) =>
              player.id !== newsSpeaker.id && canSpeak(player.id, 'morning_lucky'),
          );
          if (lucky) {
            add(lucky.id, 'morning_lucky', null);
          }
        }
      } else {
        const quiet = ordered('morning-quiet').find((player) =>
          canSpeak(player.id, 'morning_quiet'),
        );
        if (quiet) {
          add(quiet.id, 'morning_quiet', null);
        }
      }
    }

    // 2. Обвинения горожан (Б-24): не более 2 обвинений за день.
    const targets = this.townieAccusationTargets(state);
    const townieOrder = state.players
      .filter(
        (player) =>
          player.isBot &&
          player.alive &&
          (player.role === 'civilian' || player.role === 'doctor'),
      )
      .sort(
        (left, right) =>
          hash(`${state.gameId}:${state.round}:accuse-order:${left.id}`) -
          hash(`${state.gameId}:${state.round}:accuse-order:${right.id}`),
      );
    const alreadyAccused = spoken.filter((item) => {
      if (item.kind !== 'accuse_suspicious') {
        return false;
      }
      const actor = state.players.find((player) => player.id === item.actorId);
      return actor !== undefined && !isMafiaRole(actor.role);
    }).length;
    let remaining = Math.max(0, 2 - alreadyAccused);
    for (const bot of townieOrder) {
      if (remaining <= 0) {
        break;
      }
      const target = targets.get(bot.id);
      if (target === undefined) {
        continue;
      }
      if (add(bot.id, 'accuse_suspicious', target)) {
        remaining -= 1;
      }
    }

    const nominatedIds = new Set(
      state.nominations.flatMap((nomination) => nomination.targetIds),
    );
    const aliveMafia = state.players.filter(
      (player) => player.isBot && player.alive && isMafiaRole(player.role),
    );
    const doomed = this.doomedMafiaSeats(state);

    // 3. Контр-шериф (Б-29): если настоящий шериф публично назвал мафией живого
    // союзника, один самый доверенный бот-мафия (не сам обвинённый) ложно
    // вскрывается шерифом и «проверяет» его как мирного — один раз за партию.
    // Планируется раньше защит и обвинений, чтобы реплика не потерялась из-за
    // лимита в 2 реплики на бота за фазу.
    const realAccused = this.claimantAccusedOwnTeammate(state);
    if (realAccused !== null && !this.mafiaMadeSheriffClaim(state)) {
      const claimerSeat = pickBySuspicion(
        aliveMafia
          .filter(
            (player) =>
              player.seat !== realAccused && canSpeak(player.id, 'sheriff_found_civilian'),
          )
          .map((player) => player.seat),
        suspicionScores(state),
        'min',
        `${state.gameId}:${state.round}:counter-sheriff`,
      );
      const claimer =
        claimerSeat === null
          ? undefined
          : aliveMafia.find((player) => player.seat === claimerSeat);
      if (claimer) {
        add(claimer.id, 'sheriff_found_civilian', realAccused);
      }
    }

    // 4. Мафия защищает выставленного союзника (Б-25), обречённого — сдаёт (Б-31).
    const nominatedMafia = aliveMafia.filter((player) => nominatedIds.has(player.id));
    for (const ally of nominatedMafia) {
      if (doomed.has(ally.seat)) {
        continue; // обречённого союзника не защищаем — его «сдают» (Б-31)
      }
      const defended =
        spoken.some((item) => item.kind === 'defend_ally' && item.targetSeat === ally.seat) ||
        plan.some((item) => item.kind === 'defend_ally' && item.targetSeat === ally.seat);
      if (defended) {
        continue;
      }
      const defender = aliveMafia
        .filter((player) => player.id !== ally.id)
        .sort(
          (left, right) =>
            hash(`${state.phaseId}:defend:${ally.id}:${left.id}`) -
            hash(`${state.phaseId}:defend:${ally.id}:${right.id}`),
        )
        .find((player) => canSpeak(player.id, 'defend_ally'));
      if (defender) {
        add(defender.id, 'defend_ally', ally.seat);
      }
    }
    const mafiaOrder = [...aliveMafia].sort(
      (left, right) =>
        hash(`${state.gameId}:${state.round}:mafia-order:${left.id}`) -
        hash(`${state.gameId}:${state.round}:mafia-order:${right.id}`),
    );
    let accusers: GamePlayer[];
    if (doomed.size > 0) {
      // «Сдача»: самый доверенный живой бот-мафия, сам не обречённый, обвиняет союзника.
      const trusted = pickBySuspicion(
        aliveMafia
          .filter((player) => !doomed.has(player.seat))
          .map((player) => player.seat),
        suspicionScores(state),
        'min',
        `${state.gameId}:${state.round}:sacrifice-accuser`,
      );
      const accuser = trusted === null
        ? undefined
        : aliveMafia.find((player) => player.seat === trusted);
      accusers = accuser ? [accuser] : [];
    } else if (nominatedMafia.length > 0) {
      accusers = mafiaOrder.filter((player) =>
        nominatedMafia.some((ally) => ally.id === player.id),
      );
    } else {
      accusers = mafiaOrder.slice(0, 1);
    }
    for (const bot of accusers) {
      if (spokenKeys.has(`${bot.id}:accuse_suspicious`)) {
        continue;
      }
      const target = this.mafiaAccusationTarget(state, bot);
      if (target !== null) {
        add(bot.id, 'accuse_suspicious', target);
      }
    }

    return plan;
  }

  /**
   * Цель горожанина по личной оценке. Заявления шерифа влияют на оценку,
   * а проверенных мирных доверенного заявителя бот исключает из целей.
   */
  private townieAccusationTargets(
    state: GameState,
    coordinated = true,
    allowed?: readonly number[],
  ): Map<string, number> {
    const result = new Map<string, number>();
    const alive = state.players.filter((player) => player.alive);
    const bots = alive.filter((player) =>
      player.isBot && (player.role === 'civilian' || player.role === 'doctor'),
    ).sort((left, right) =>
      hash(`${state.gameId}:${state.round}:accuse-order:${left.id}`) -
      hash(`${state.gameId}:${state.round}:accuse-order:${right.id}`),
    );
    const used = new Set<number>();
    for (const bot of bots) {
      const beliefs = mafiaBeliefs(state, bot);
      const scores = beliefScores(state, bot);
      const trusted = trustedSheriffSeat(state, bot);
      const cleared = trusted === null ? new Set<number>() : sheriffClearedSeats(state, trusted);
      const candidates = alive.filter((player) =>
        player.seat !== bot.seat &&
        !cleared.has(player.seat) &&
        (allowed === undefined || allowed.includes(player.seat)) &&
        (beliefs.get(player.seat) ?? 0) > 0,
      ).map((player) => player.seat);
      const fresh = coordinated ? candidates : candidates.filter((seat) => !used.has(seat));
      const target = pickBySuspicion(
        fresh.length ? fresh : candidates,
        scores,
        'max',
        coordinated
          ? `${state.gameId}:${state.round}:city-vote`
          : `${state.gameId}:${state.round}:${bot.id}:accuse`,
      );
      if (target !== null) {
        used.add(target);
        result.set(bot.id, target);
      }
    }
    return result;
  }

  /**
   * Цель обвинения/выставления мафии по Б-25/Б-28: не-мафия, по возможности
   * обвинитель мафии/шериф; иначе — самый подозрительный для города горожанин
   * (по матрице), чтобы мафия подталкивала город к его изгнанию.
   */
  private mafiaAccusationTarget(state: GameState, bot: GamePlayer): number | null {
    const alive = state.players.filter((player) => player.alive);
    const scores = suspicionScores(state);
    // Б-31: «сдача» обречённого союзника — обвиняем и выставляем его, а не горожанина.
    const doomed = this.doomedMafiaSeats(state);
    const doomedTargets = alive
      .filter(
        (player) =>
          player.seat !== bot.seat &&
          isMafiaRole(player.role) &&
          doomed.has(player.seat),
      )
      .map((player) => player.seat);
    if (doomedTargets.length > 0) {
      return pickBySuspicion(
        doomedTargets,
        scores,
        'max',
        `${state.gameId}:${state.round}:${bot.id}:sacrifice`,
      );
    }
    const nominatedIds = new Set(
      state.nominations.flatMap((nomination) => nomination.targetIds),
    );
    const nominatedMafia = alive.filter(
      (player) => isMafiaRole(player.role) && nominatedIds.has(player.id),
    );
    const nominators = state.nominations
      .filter((nomination) =>
        nomination.targetIds.some((id) =>
          nominatedMafia.some((player) => player.id === id),
        ),
      )
      .map((nomination) => state.players.find((player) => player.id === nomination.voterId))
      .filter(
        (player): player is GamePlayer =>
          player !== undefined &&
          player.alive &&
          !isMafiaRole(player.role) &&
          player.seat !== bot.seat,
      )
      .sort((left, right) => left.seat - right.seat);
    if (nominators.length > 0) {
      // Дискредитирует самого доверенного из обвинителей мафии (наименьшее подозрение).
      return pickBySuspicion(
        nominators.map((player) => player.seat),
        scores,
        'min',
        `${state.gameId}:${state.round}:${bot.id}:accuse-mafia`,
      );
    }
    const known = this.knownSheriffSeat(state);
    if (
      known !== null &&
      known !== bot.seat &&
      !this.isMafiaSeat(state, known) &&
      alive.some((player) => player.seat === known)
    ) {
      return known;
    }
    const revealed = this.revealedSheriff(state);
    if (revealed && revealed.alive && revealed.seat !== bot.seat) {
      return revealed.seat;
    }
    const accused = this.publicAccusedSeat(state);
    if (
      accused !== null &&
      accused !== bot.seat &&
      !this.isMafiaSeat(state, accused) &&
      alive.some((player) => player.seat === accused)
    ) {
      return accused;
    }
    const pool = alive
      .filter(
        (player) =>
          player.seat !== bot.seat && !isMafiaRole(player.role),
      )
      .sort((left, right) => left.seat - right.seat);
    if (pool.length === 0) {
      return null;
    }
    return pickBySuspicion(
      pool.map((player) => player.seat),
      scores,
      'max',
      `${state.gameId}:${state.round}:${bot.id}:accuse-mafia-pool`,
    );
  }

  /** Публично раскрывшиеся положительные роли (по репликам журнала). */
  private revealedPositiveSeats(state: GameState): Map<number, 'sheriff' | 'doctor'> {
    const result = new Map<number, 'sheriff' | 'doctor'>();
    for (const event of state.log) {
      if (event.type !== 'player_speech') {
        continue;
      }
      const kind = event.payload.kind;
      const actorId = event.payload.actorId;
      if (typeof actorId !== 'string') {
        continue;
      }
      const actor = state.players.find((player) => player.id === actorId);
      if (!actor) {
        continue;
      }
      if (
        kind === 'sheriff_reveal' ||
        kind === 'sheriff_found_mafia' ||
        kind === 'sheriff_found_civilian'
      ) {
        result.set(actor.seat, 'sheriff');
      } else if (kind === 'doctor_reveal') {
        result.set(actor.seat, 'doctor');
      }
    }
    return result;
  }

  /** Поддержка раскрывшегося в `vote_speech` шерифа или доктора (Б-26). */
  private nextVoteSpeechSupport(state: GameState): BotUtterance | null {
    if (state.phase !== 'vote_speech' || !state.voteSpeech) {
      return null;
    }
    const speech = state.voteSpeech;
    const speakerId = speech.candidates[speech.speakerIndex];
    if (!speakerId) {
      return null;
    }
    const speaker = state.players.find((player) => player.id === speakerId);
    if (!speaker) {
      return null;
    }
    const spoken = this.phaseSpeeches(state);
    if (
      spoken.some(
        (item) => item.kind === 'support_sheriff' || item.kind === 'support_doctor',
      )
    ) {
      return null;
    }
    const reveal = spoken.find(
      (item) =>
        item.actorId === speakerId &&
        (item.kind === 'sheriff_reveal' ||
          item.kind === 'sheriff_found_mafia' ||
          item.kind === 'sheriff_found_civilian' ||
          item.kind === 'doctor_reveal'),
    );
    if (!reveal) {
      return null;
    }
    const kind: SpeechKind =
      reveal.kind === 'doctor_reveal' ? 'support_doctor' : 'support_sheriff';
    const candidateIds = new Set(speech.candidates);
    const speakerIsMafiaClaim = kind === 'support_sheriff' && isMafiaRole(speaker.role);
    const supporter = state.players
      .filter((player) => player.isBot && player.alive && !candidateIds.has(player.id))
      .filter((player) => {
        if (kind === 'support_doctor') {
          return player.role === 'civilian' || player.role === 'doctor';
        }
        if (speakerIsMafiaClaim) {
          // Лже-шерифа поддерживают свои же мафиози (Б-29).
          return isMafiaRole(player.role);
        }
        // Горожанин поддерживает заявителя, которому доверяет по доступным сведениям.
        return (
          (player.role === 'civilian' || player.role === 'doctor') &&
          trustedSheriffSeat(state, player) === speaker.seat
        );
      })
      .sort(
        (left, right) =>
          hash(`${state.phaseId}:support:${left.id}`) -
          hash(`${state.phaseId}:support:${right.id}`),
      )[0];
    if (!supporter) {
      return null;
    }
    return { actorId: supporter.id, kind, targetSeat: speaker.seat };
  }

  private speakInSpeechPhase(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      return;
    }
    const { state } = ctx;
    if (state.phase === 'last_word') {
      const speaker = state.lastWord
        ? state.players.find((player) => player.id === state.lastWord!.playerId)
        : undefined;
      if (speaker?.isBot && this.speakAsLeaving(roomId, code, state, speaker)) {
        this.kick(roomId);
      }
      return;
    }
    if (state.phase === 'defense' && state.defense) {
      const speakerId = state.defense.candidates[state.defense.speakerIndex];
      const speaker = state.players.find((player) => player.id === speakerId);
      if (speaker?.isBot && speaker.alive && this.speakAsLeaving(roomId, code, state, speaker)) {
        this.kick(roomId);
      }
      return;
    }
    if (state.phase === 'vote_speech' && state.voteSpeech) {
      const speakerId = state.voteSpeech.candidates[state.voteSpeech.speakerIndex];
      const speaker = state.players.find((player) => player.id === speakerId);
      if (speaker?.isBot && speaker.alive && this.speakAsLeaving(roomId, code, state, speaker)) {
        // Кандидат высказался — очередь поддержки (Б-26, Б-42) строится уже с его репликой.
        this.kick(roomId);
      }
    }
  }

  /** Реплика бота-кандидата или изгнанного: вскрытие положительной роли или ложь отрицательной. */
  private speakAsLeaving(
    roomId: string,
    code: string,
    state: GameState,
    speaker: GamePlayer,
  ): boolean {
    const phaseStart = state.log.map((event) => event.type).lastIndexOf('phase_changed');
    const spokenKinds = new Set(
      state.log
        .slice(phaseStart + 1)
        .filter((event) => event.type === 'player_speech' && event.payload.actorId === speaker.id)
        .map((event) => event.payload.kind as SpeechKind),
    );
    if (isMafiaRole(speaker.role)) {
      if (spokenKinds.size > 0) {
        return false;
      }
      if (state.phase === 'last_word') {
        // Последнее слово: мафия до конца лжёт о роли (Б-17).
        const lies: SpeechKind[] = ['lie_doctor', 'lie_sheriff', 'lie_civilian'];
        const kind = lies[hash(`${state.phaseId}:${speaker.id}:lie`) % lies.length]!;
        this.speak(roomId, code, state, speaker, kind, null);
        return true;
      }
      // Оправдание в defense/vote_speech: мафия просто заявляет, что она мирная,
      // без «Я ошибся» — раньше она ничего не утверждала.
      this.speak(roomId, code, state, speaker, 'claim_civilian', null);
      return true;
    }
    if (speaker.role === 'sheriff') {
      if (
        spokenKinds.has('sheriff_reveal') ||
        spokenKinds.has('sheriff_found_mafia') ||
        spokenKinds.has('sheriff_found_civilian')
      ) {
        return false;
      }
      const checks = this.checkHistory(state, 'sheriff_check').filter(
        (record) =>
          (record.answer === 'mafia' || record.answer === 'civilian') &&
          state.players.some((player) => player.seat === record.targetSeat),
      );
      if (checks.length === 0) {
        this.speak(roomId, code, state, speaker, 'sheriff_reveal', null);
        return true;
      }
      // Шериф-бот называет всех, кого успел проверить, и результат каждой проверки.
      const variant = this.variantFor(
        state,
        speaker,
        'sheriff_found_mafia',
        checks.at(-1)?.targetSeat ?? null,
      );
      const script = sheriffReportScript(checks, variant);
      this.speak(roomId, code, state, speaker, script.kind, script.targetSeat, script);
      return true;
    }
    if (speaker.role === 'doctor' && !spokenKinds.has('doctor_reveal')) {
      this.speak(roomId, code, state, speaker, 'doctor_reveal', null);
      return true;
    }
    return false;
  }

  /**
   * Выбор формулировки (Б-41): `auto` — детерминированно по партии, кругу,
   * фазе, боту, виду и цели реплики; иначе — принудительный вариант.
   */
  private variantFor(
    state: GameState,
    speaker: GamePlayer,
    kind: SpeechKind,
    targetSeat: number | null,
  ): SpeechVariant {
    if (this.speechVariant === 'classic' || this.speechVariant === 'alt') {
      return this.speechVariant;
    }
    return hash(
      `${state.gameId}:${state.round}:${state.phaseId}:${speaker.id}:${kind}:${targetSeat ?? '-'}:variant`,
    ) %
      2 ===
      0
      ? 'classic'
      : 'alt';
  }

  private speak(
    roomId: string,
    code: string,
    state: GameState,
    speaker: GamePlayer,
    kind: SpeechKind,
    targetSeat: number | null,
    script?: { text: string; phraseIds: string[] },
  ): void {
    const { text, phraseIds } =
      script ?? speechScript(kind, targetSeat, this.variantFor(state, speaker, kind, targetSeat));
    try {
      this.gameService.speak(roomId, code, speaker.id, kind, targetSeat, text, phraseIds);
    } catch {
      // Реплика уже произнесена или фаза закрыта.
    }
  }

  // ----- выставление кандидатов -----

  /**
   * Боты выставляют кандидатов днём (§4.1.7а): шериф — найденную мафию,
   * мафия и дон — заявителя или обвинённого, горожане — цель по своей оценке.
   */
  /** Планирует выставление кандидатов ботами один раз на фазу (Б-42). */
  private scheduleNomination(roomId: string, code: string, state: GameState, at: number): void {
    const existing = this.nominationQueue.get(roomId);
    if (existing && existing.phaseId === state.phaseId) {
      return;
    }
    if (existing) {
      this.clearNominationQueue(roomId);
    }
    if (this.pendingBotNomination(state).length === 0) {
      return;
    }
    const timer = this.setTimer(() => {
      const entry = this.nominationQueue.get(roomId);
      if (entry && entry.timer === timer) {
        this.nominationQueue.delete(roomId);
      }
      try {
        this.nominateBots(roomId, code);
      } catch {
        // Фаза уже сменилась.
      }
    }, Math.max(0, at));
    this.nominationQueue.set(roomId, { timer, phaseId: state.phaseId });
  }

  private pendingBotNomination(state: GameState): GamePlayer[] {
    const nominated = new Set(state.nominations.map((nomination) => nomination.voterId));
    return state.players.filter(
      (player) => player.isBot && player.alive && !nominated.has(player.id),
    );
  }

  private nominateBots(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx || ctx.state.phase !== 'day') {
      return;
    }
    const { state } = ctx;
    const nominated = new Set(state.nominations.map((nomination) => nomination.voterId));
    for (const bot of state.players) {
      if (!bot.isBot || !bot.alive || nominated.has(bot.id)) {
        continue;
      }
      const targetSeats = this.nominationTargetsFor(state, bot);
      try {
        this.gameService.nominate(roomId, code, bot.id, targetSeats);
      } catch {
        // Фаза уже сменилась или бот уже выставил — следующий тик пересчитает.
      }
    }
  }

  private nominationTargetsFor(state: GameState, bot: GamePlayer): number[] {
    const isValid = (seat: number | null): seat is number =>
      seat !== null &&
      seat !== bot.seat &&
      state.players.some((player) => player.seat === seat && player.alive);
    if (isMafiaRole(bot.role)) {
      const target = this.mafiaAccusationTarget(state, bot);
      return isValid(target) ? [target] : [];
    }
    if (bot.role === 'sheriff') {
      const found = this.sheriffFoundMafiaSeat(state);
      return isValid(found) ? [found] : [];
    }
    // Мирные и доктор выставляют своего обвиняемого (Б-24).
    const target = this.townieAccusationTargets(state, true).get(bot.id) ?? null;
    return isValid(target) ? [target] : [];
  }

  private isMafiaSeat(state: GameState, seat: number): boolean {
    const player = state.players.find((item) => item.seat === seat);
    return player !== undefined && isMafiaRole(player.role);
  }

  // ----- голосование -----

  private castBotVotes(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      return;
    }
    const { state } = ctx;
    if (state.phase !== 'vote' || !state.vote || state.vote.closed) {
      return;
    }
    if (state.settings.votingMode !== 'app') {
      return;
    }
    const vote = state.vote;
    const alreadyVoted = new Set(vote.votes.map((item) => item.voterId));
    const allowed = state.players
      .filter((player) => player.alive)
      .filter(
        (player) =>
          vote.candidates === null || vote.candidates.includes(player.id),
      )
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const accused = this.publicAccusedSeat(state);
    const mafiaTarget = this.mafiaVoteTarget(state, allowed, accused);
    const sheriffFind = this.sheriffFoundMafiaSeat(state);
    const townieTargets = this.townieAccusationTargets(state, true, allowed);
    // Б-38/Б-39: в переголосовании и в турах двойного изгнания городские боты
    // консолидируются вокруг одного общего лидера, а не расходятся по своим целям.
    const consensusMode = vote.isRevote || vote.doubleExile;
    const consensus = consensusMode
      ? this.consensusVoteTarget(
          state,
          allowed,
          vote.isRevote ? 'revote-leader' : 'double-exile-leader',
        )
      : null;
    for (const bot of state.players) {
      if (!bot.isBot || !bot.alive || alreadyVoted.has(bot.id)) {
        continue;
      }
      let targetSeat: number | null = null;
      if (isMafiaRole(bot.role)) {
        targetSeat = mafiaTarget;
      } else if (bot.role === 'sheriff') {
        if (sheriffFind !== null && allowed.includes(sheriffFind) && sheriffFind !== bot.seat) {
          targetSeat = sheriffFind;
        } else if (consensus !== null && consensus !== bot.seat) {
          targetSeat = consensus;
        } else if (accused !== null && allowed.includes(accused) && accused !== bot.seat) {
          targetSeat = accused;
        } else {
          const cleared = sheriffClearedSeats(state, bot.seat);
          for (const check of this.checkHistory(state, 'sheriff_check')) {
            if (check.answer === 'civilian') cleared.add(check.targetSeat);
          }
          const candidates = allowed.filter((seat) => seat !== bot.seat && !cleared.has(seat));
          targetSeat = pickBySuspicion(
            candidates,
            beliefScores(state, bot),
            'max',
            `${state.gameId}:${state.round}:sheriff-vote`,
          );
        }
      } else {
        targetSeat = townieTargets.get(bot.id) ?? null;
      }
      try {
        this.gameService.castVote(
          roomId,
          code,
          bot.id,
          vote.roundNo,
          targetSeat,
          targetSeat === null,
        );
      } catch {
        // Голос уже учтён или тур закрыт.
      }
    }
  }

  /**
   * Общий лидер для городских ботов в переголосовании и при двойном изгнании
   * (Б-38, Б-39): живой допустимый игрок с максимальной оценкой матрицы, кроме
   * публично раскрывшихся положительных ролей; при равенстве — `hash` от партии,
   * круга и места (одинаков для всех ботов).
   */
  private consensusVoteTarget(
    state: GameState,
    allowed: readonly number[],
    salt: 'revote-leader' | 'double-exile-leader',
  ): number | null {
    const revealedPositive = this.revealedPositiveSeats(state);
    const pool = allowed.filter(
      (seat) =>
        !revealedPositive.has(seat) &&
        state.players.some((player) => player.seat === seat && player.alive),
    );
    if (pool.length === 0) {
      return null;
    }
    return pickBySuspicion(
      pool,
      suspicionScores(state),
      'max',
      `${state.gameId}:${state.round}:${salt}`,
    );
  }

  /** Верит ли горожанин-бот последнему слову изгнанного настоящего доктора (Б-37). */

  /** Место настоящего доктора, раскрывшегося в последнем слове текущего круга (Б-37). */

  /**
   * Цель мирного, поверившего последнему слову изгнанного доктора (Б-37):
   * живой допустимый игрок, который в этом круге активнее всех выставлял и
   * обвинял доктора; при равенстве — выше оценка матрицы, затем `hash`.
   */

  /** Это настоящий шериф, раскрывшийся в последнем слове и уже выбывший (Б-37). */

  /**
   * Единая цель мафии в голосовании: шериф по подсказке дона (Б-12) → сдача
   * обречённого союзника (Б-31) → обвинённый шерифом горожанин → при мафии среди
   * кандидатов — горожанин с наибольшим публичным давлением (Б-30) → самый
   * подозрительный для города горожанин по матрице (Б-28).
   */
  private mafiaVoteTarget(state: GameState, allowed: number[], accused: number | null): number | null {
    const isMafiaSeat = (seat: number) => {
      const player = state.players.find((item) => item.seat === seat);
      return player !== undefined && isMafiaRole(player.role);
    };
    const hint = this.knownSheriffSeat(state);
    if (hint !== null && allowed.includes(hint) && !isMafiaSeat(hint)) {
      return hint;
    }
    const scores = suspicionScores(state);
    const salt = `${state.gameId}:${state.round}:${state.vote?.roundNo}:mafia-vote`;
    // Б-31: сдача обречённого союзника — мафия голосует вместе с городом.
    const doomed = this.doomedMafiaSeats(state);
    const doomedAllowed = allowed.filter((seat) => doomed.has(seat));
    if (doomedAllowed.length > 0) {
      return pickBySuspicion(doomedAllowed, scores, 'max', `${salt}:doomed`);
    }
    if (accused !== null && allowed.includes(accused) && !isMafiaSeat(accused)) {
      return accused;
    }
    const targets = allowed.filter((seat) => !isMafiaSeat(seat));
    if (targets.length === 0) {
      return null;
    }
    if (
      state.vote?.doubleExile === true ||
      (state.vote?.candidates !== null &&
        state.vote?.candidates !== undefined &&
        allowed.some((seat) => isMafiaSeat(seat)))
    ) {
      // Б-30: защита своих — консолидируем голос против горожанина-кандидата с
      // наибольшим публичным давлением (выставления и обвинения текущего круга).
      // Б-39: в двойном изгнании мафия так же давит на горожанина с наибольшим
      // публичным давлением, даже если среди кандидатов нет мафии.
      const pressure = this.publicPressure(state);
      let best: number | null = null;
      let bestPressure = 0;
      let bestScore = 0;
      let bestHash = 0;
      for (const seat of targets) {
        const seatPressure = pressure.get(seat) ?? 0;
        const seatScore = scores.get(seat) ?? 0;
        const value = hash(`${salt}:${seat}`);
        const better =
          best === null ||
          seatPressure > bestPressure ||
          (seatPressure === bestPressure && seatScore > bestScore) ||
          (seatPressure === bestPressure && seatScore === bestScore && value < bestHash);
        if (better) {
          best = seat;
          bestPressure = seatPressure;
          bestScore = seatScore;
          bestHash = value;
        }
      }
      return best;
    }
    // Без подсказки и обвинения шерифа мафия голосует против самого подозрительного
    // для города горожанина (по матрице подозрений), чтобы его изгнали.
    return pickBySuspicion(targets, scores, 'max', salt);
  }

  // ----- знания из журнала -----

  private checkHistory(state: GameState, kind: 'don_check' | 'sheriff_check'): CheckRecord[] {
    const records: CheckRecord[] = [];
    for (const event of state.log) {
      if (event.type !== kind) {
        continue;
      }
      const targetSeat = event.payload.targetSeat;
      const answer = event.payload.answer;
      if (typeof targetSeat === 'number' && typeof answer === 'string') {
        records.push({ targetSeat, answer });
      }
    }
    return records;
  }

  /** Кто из заявителей назвал мафией живого члена известной мафии команды. */
  private claimantAccusedOwnTeammate(state: GameState): number | null {
    for (let index = state.log.length - 1; index >= 0; index -= 1) {
      const event = state.log[index]!;
      if (
        event.type !== 'player_speech' ||
        event.visibility !== 'all' ||
        event.payload.kind !== 'sheriff_found_mafia'
      ) {
        continue;
      }
      const actor = speechActor(state, event);
      if (!actor) {
        continue;
      }
      const seat = event.payload.targetSeat;
      if (typeof seat !== 'number') {
        continue;
      }
      const target = state.players.find((player) => player.seat === seat);
      if (target && target.alive && isMafiaRole(target.role)) {
        return seat;
      }
    }
    return null;
  }

  /** Уже ли мафия публично заявляла о роли шерифа (контр-шериф один раз за партию, Б-29). */
  private mafiaMadeSheriffClaim(state: GameState): boolean {
    return state.log.some((event) => {
      if (
        event.type !== 'player_speech' ||
        event.visibility !== 'all' ||
        !SHERIFF_CLAIM_KINDS.has(event.payload.kind as string)
      ) {
        return false;
      }
      const actor = speechActor(state, event);
      return actor !== null && isMafiaRole(actor.role);
    });
  }

  /** Цель подсказки мафии: живой шериф, найденный доном (Б-12). */
  private knownSheriffSeat(state: GameState): number | null {
    const checks = this.checkHistory(state, 'don_check');
    for (let index = checks.length - 1; index >= 0; index -= 1) {
      const record = checks[index]!;
      if (record.answer !== 'sheriff') {
        continue;
      }
      const target = state.players.find((player) => player.seat === record.targetSeat);
      if (target && target.alive && target.role === 'sheriff') {
        return target.seat;
      }
      return null;
    }
    return null;
  }

  private sheriffFoundMafiaSeat(state: GameState): number | null {
    const checks = this.checkHistory(state, 'sheriff_check');
    for (let index = checks.length - 1; index >= 0; index -= 1) {
      const record = checks[index]!;
      if (record.answer !== 'mafia') {
        continue;
      }
      const target = state.players.find((player) => player.seat === record.targetSeat);
      if (target && target.alive) {
        return target.seat;
      }
    }
    return null;
  }

  /** Публично обвинённый шерифом игрок (последняя реплика `sheriff_found_mafia`). */
  private publicAccusedSeat(state: GameState): number | null {
    for (let index = state.log.length - 1; index >= 0; index -= 1) {
      const event = state.log[index]!;
      if (event.type !== 'player_speech' || event.payload.kind !== 'sheriff_found_mafia') {
        continue;
      }
      const seat = event.payload.targetSeat;
      if (typeof seat !== 'number') {
        continue;
      }
      const target = state.players.find((player) => player.seat === seat);
      if (target && target.alive) {
        return seat;
      }
    }
    return null;
  }

  /** Публично раскрывшийся шериф (реплика или вскрытие). */
  private revealedSheriff(state: GameState): GamePlayer | null {
    const seat = sheriffClaimers(state)[0];
    return state.players.find((player) => player.seat === seat && player.alive) ?? null;
  }

  /** Запрет Р-6 для доктора-бота: цель прошлой ночи, если раунды соседние. */
  private forbiddenHealSeat(state: GameState): number | null {
    if (state.doctorLastTargetId === null || state.doctorLastRound !== state.round - 1) {
      return null;
    }
    return state.players.find((player) => player.id === state.doctorLastTargetId)?.seat ?? null;
  }

  // ----- таймеры -----

  private schedule(roomId: string, delay: number, callback: () => void): Timer {
    const timer = this.setTimer(() => {
      this.timers.get(roomId)?.delete(timer);
      try {
        callback();
      } catch {
        // Ошибка бота не должна ронять сервер.
      }
    }, Math.max(0, delay));
    const set = this.timers.get(roomId) ?? new Set<Timer>();
    set.add(timer);
    this.timers.set(roomId, set);
    return timer;
  }

  private clearTimers(roomId: string): void {
    const set = this.timers.get(roomId);
    if (!set) {
      return;
    }
    for (const timer of set) {
      this.clearTimer(timer);
    }
    this.timers.delete(roomId);
  }

  private clearSpeechQueue(roomId: string): void {
    const entry = this.speechQueue.get(roomId);
    if (!entry) {
      return;
    }
    this.clearTimer(entry.timer);
    this.speechQueue.delete(roomId);
  }

  private clearNominationQueue(roomId: string): void {
    const entry = this.nominationQueue.get(roomId);
    if (!entry) {
      return;
    }
    this.clearTimer(entry.timer);
    this.nominationQueue.delete(roomId);
  }

  private clearRoom(roomId: string): void {
    this.clearTimers(roomId);
    this.clearSpeechQueue(roomId);
    this.clearNominationQueue(roomId);
    this.dayPlans.delete(roomId);
    this.recommendations.delete(roomId);
    this.greetingSpeakerKeys.delete(roomId);
    this.greetingDiscussionKeys.delete(roomId);
    this.dayTurnKeys.delete(roomId);
  }
}

/** Текст совета ведущему (v0.17, Б-47): «Бот 3 советует: стрелять в 5». */
function hostAdviceText(
  nick: string,
  action: HostActionAdviceAction,
  targetSeat: number | null,
): string {
  if (targetSeat === null) {
    return `${nick} советует: пропустить ход`;
  }
  const verb = action === 'shoot' ? 'стрелять в' : action === 'heal' ? 'лечить' : 'проверить';
  return `${nick} советует: ${verb} ${targetSeat}`;
}

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}
