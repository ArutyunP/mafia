/**
 * Типы игрового ядра. Ядро — чистый TypeScript: ни Socket.IO, ни БД, ни DOM.
 */

/** Роли MVP (§4.1 апроува, «базовые роли»). */
export type Role = 'civilian' | 'mafia' | 'don' | 'sheriff' | 'doctor';

/** Основные состояния партии (§4.1.2). */
export type MainPhase =
  | 'lobby'
  | 'dealing'
  | 'greeting'
  | 'night'
  | 'morning'
  | 'day'
  | 'defense'
  | 'vote'
  | 'vote_speech'
  | 'last_word'
  | 'finished';

/** Ночные подфазы в фиксированном порядке (§4.1.3). */
export type NightPhase =
  | 'night_intro'
  | 'mafia_meet'
  | 'mafia_shot'
  | 'don_check'
  | 'sheriff_check'
  | 'doctor_heal'
  | 'night_resolve';

/** Полный список фаз из §4.1.2–4.1.3. */
export type Phase = MainPhase | NightPhase;

export type PlayMode = 'local' | 'remote';
export type VotingMode = 'host' | 'app';
export type Winner = 'city' | 'mafia' | 'aborted';

/** Профиль встроенного бота (v0.16, Б-45): характер и темп реплик. */
export type BotProfile = 'novice' | 'analyst' | 'aggressor';

export const BOT_PROFILES: readonly BotProfile[] = ['novice', 'analyst', 'aggressor'];

/** Проверка значения профиля бота (v0.16, Б-45). */
export function isBotProfile(value: unknown): value is BotProfile {
  return value === 'novice' || value === 'analyst' || value === 'aggressor';
}

/** Адресность доменного события: всем, только ведущему или конкретному игроку. */
export type Visibility = 'all' | 'host' | `player:${string}`;

export interface Settings {
  playMode: PlayMode;
  votingMode: VotingMode;
  dayTimerSec: number;
  revealEliminatedRole: boolean;
  highlightAction: boolean;
  vibration: boolean;
  /** Этап 1.3 (Д-2, Д-6): знакомство и день идут по очереди ходов. */
  turnMode?: boolean;
}

/** Игрок в лобби до старта партии. */
export interface Player {
  id: string;
  nick: string;
  /** Встроенный бот: ходы делает серверный движок, а не сокет. */
  isBot?: boolean;
  /** Профиль бота (`novice`/`analyst`/`aggressor`); для людей не задаётся. */
  botProfile?: BotProfile;
}

/** Игрок внутри партии: место, роль, признак жизни. */
export interface GamePlayer extends Player {
  seat: number;
  role: Role;
  isBot: boolean;
  alive: boolean;
  eliminatedAtRound: number | null;
  eliminatedCause: 'night' | 'vote' | null;
}

/** Последнее слово изгнанного голосованием (§4.11.4). */
export interface LastWord {
  playerId: string;
  ballotNo: 1 | 2;
  doubleExile: boolean;
}

/** Виды реплик ботов (§4.11.3). */
export type SpeechKind =
  | 'sheriff_found_mafia'
  | 'sheriff_found_civilian'
  | 'sheriff_reveal'
  | 'doctor_reveal'
  | 'lie_doctor'
  | 'lie_sheriff'
  | 'lie_civilian'
  | 'claim_civilian'
  | 'morning_killed_news'
  | 'morning_lucky'
  | 'morning_quiet'
  | 'accuse_suspicious'
  | 'defend_ally'
  | 'support_sheriff'
  | 'support_doctor'
  | 'greeting_intro'
  | 'greeting_suspicion'
  | 'analyze_suspicious'
  | 'chat_defend'
  | 'chat_accuse'
  | 'chat_assert'
  | 'chat_analyze'
  | 'chat_doubt'
  | 'chat_support'
  | 'chat_other';

/** Состав ролей; `mafia` — общее число чёрных, включая дона (§4.2.2). */
export interface Composition {
  mafia: number;
  don: number;
  sheriff: number;
  doctor: number;
  civilian: number;
}

export type CheckAnswer = 'mafia' | 'civilian' | 'sheriff' | 'not_sheriff';

export interface CheckResult {
  targetId: string;
  targetSeat: number;
  answer: CheckAnswer;
}

export interface MafiaVote {
  actorId: string;
  targetId: string | null;
}

export interface NightResult {
  /** Выбранная мафией цель; null — промах. */
  shotTargetId: string | null;
  /** Фактически погибший; null — никто. */
  killedId: string | null;
  /** Лечение пришлось на цель выстрела. */
  healed: boolean;
  /** Выстрел отменён лечением. */
  cancelled: boolean;
  /** Равенство голосов мафии без дона. */
  tie: boolean;
  /** Выстрела не было. */
  missed: boolean;
  /** Жертву определил дон при расколе. */
  donDecided: boolean;
}

export interface NightState {
  mafiaVotes: MafiaVote[];
  donCheck: CheckResult | null;
  sheriffCheck: CheckResult | null;
  doctorHealTargetId: string | null;
  /** Доктор отправил ход: лечение или осознанный пропуск. */
  doctorActed: boolean;
  resolved: NightResult | null;
}

export interface Vote {
  voterId: string;
  targetId: string | null;
  abstain: boolean;
}

export interface VoteResult {
  eliminatedId: string | null;
  tallies: Array<{ seat: number; count: number }>;
  tie: boolean;
  roundNo: number;
  /** Нужно переголосование среди лидеров. */
  revote: boolean;
}

/** Выставление кандидатов живым игроком в дневной фазе (§4.1.7а). */
export interface Nomination {
  voterId: string;
  /** До двух целей; пусто — игрок воздержался. */
  targetIds: string[];
}

/** Оправдательные речи выставленных на голосование (по 30 с каждому). */
export interface Defense {
  /** Выставленные игроки: уникальные, живые, по возрастанию мест. */
  candidates: string[];
  /** Индекс текущего выступающего в `candidates`. */
  speakerIndex: number;
}

export interface VoteState {
  ballotNo: 1 | 2;
  doubleExile: boolean;
  /** Тур голосования: 1 — обычное, 2 — переголосование. */
  roundNo: number;
  /** null — цели — все живые; массив — целью может быть только перечисленные (выставленные или лидеры). */
  candidates: string[] | null;
  /** true — тур переголосования среди лидеров после равенства. */
  isRevote: boolean;
  votes: Vote[];
  result: VoteResult | null;
  /** Первый тур дал равенство и ждёт переголосования (речи кандидатов). */
  revote: boolean;
  closed: boolean;
}

/** Оправдательные речи кандидатов после первого равенства голосов (по 30 с каждому). */
export interface VoteSpeech {
  /** Игроки, набравшие максимум в первом туре, по возрастанию мест. */
  candidates: string[];
  /** Индекс текущего выступающего в `candidates`. */
  speakerIndex: number;
  /** Номер тура переголосования, которое начнётся после речей. */
  roundNo: number;
  /** Номер бюллетеня: 1 — обычный, 2 — второе голосование двойного изгнания. */
  ballotNo: 1 | 2;
  doubleExile: boolean;
}

/** Фаза знакомства по очереди (этап 1.3, Д-1…Д-3). */
export interface GreetingState {
  /** intro — представляются по очереди; ready — все выступили; discussion — общее обсуждение. */
  mode: 'intro' | 'ready' | 'discussion';
  /** Идентификаторы всех игроков по возрастанию мест. */
  speakers: string[];
  speakerIndex: number;
  deadlineAt: number | null;
}

/** Очередь дневных ходов (этап 1.3, Д-5…Д-7). */
export interface DayTurn {
  /** Идентификаторы живых игроков на входе в день, по возрастанию мест. */
  speakers: string[];
  speakerIndex: number;
}

/** Таймер речи одного игрока (§4.1.8, Д-Т1…Д-Т7). */
export interface DayTimer {
  speakerId: string;
  /** Момент окончания речи; при паузе сохраняется прежним. */
  endsAt: number;
  /** Партия/таймер на паузе: отсчёт остановлен, слово остаётся за говорящим. */
  paused: boolean;
  /** Время вышло; ждём перезапуска ведущим. */
  expired: boolean;
}

/** Полное состояние партии. Авторитетно только на сервере (§4.1.1, Я-1). */
export interface GameState {
  gameId: string;
  phase: Phase;
  phaseId: string;
  /** Номер ночи/дня, с 1. */
  round: number;
  players: GamePlayer[];
  settings: Settings;
  composition: Composition;
  compositionWarnings: string[];
  seq: number;
  winner: Winner | null;
  paused: boolean;
  /** Дедлайн текущей подфазы; задаётся командой, не часами внутри ядра. */
  deadlineAt: number | null;
  startedAt: number;
  night: NightState;
  /** Выставления кандидатов в текущем дне; очищаются при входе в день и в голосование. */
  nominations: Nomination[];
  /** Оправдательные речи выставленных; null — фаза не идёт. */
  defense: Defense | null;
  vote: VoteState | null;
  /** Оправдательные речи кандидатов при равенстве; null — не идут. */
  voteSpeech: VoteSpeech | null;
  /** Идёт последнее слово изгнанного; null — не идёт. */
  lastWord: LastWord | null;
  doubleExilePending: boolean;
  /** Идёт ли таймер речи; null — не запущен или остановлен. */
  dayTimer: DayTimer | null;
  /** Знакомство по очереди; null — идёт не по правилам turnMode. */
  greeting: GreetingState | null;
  /** Очередь дневных ходов; null — день без очереди (старый режим). */
  dayTurn: DayTurn | null;
  /** Последний говорящий — для порядка «следующий по кругу» (Д-Т2). */
  dayLastSpeakerId: string | null;
  doctorLastTargetId: string | null;
  doctorLastRound: number | null;
  log: DomainEvent[];
}

export type DomainEventType =
  | 'game_started'
  | 'role_assigned'
  | 'teammates'
  | 'phase_changed'
  | 'composition_warning'
  | 'mafia_shot'
  | 'don_decided'
  | 'mafia_shot_tie'
  | 'mafia_shot_missed'
  | 'kill_cancelled_by_heal'
  | 'night_resolved'
  | 'don_check'
  | 'sheriff_check'
  | 'check_result'
  | 'doctor_heal'
  | 'doctor_repeat_blocked'
  | 'phase_timeout'
  | 'host_skip'
  | 'morning_result'
  | 'player_eliminated'
  | 'nomination_cast'
  | 'defense'
  | 'vote_accepted'
  | 'vote_result'
  | 'vote_speech'
  | 'last_word'
  | 'player_speech'
  | 'double_exile_queued'
  | 'vote_closed_by_host'
  | 'vote_timeout'
  | 'game_finished'
  | 'game_aborted'
  | 'host_pause'
  | 'host_resume'
  | 'day_timer_started'
  | 'day_timer_stopped'
  | 'day_timer_expired'
  | 'greeting_turn'
  | 'day_turn';

/** Событие журнала. `seq` монотонен в рамках партии (М-2). */
export interface DomainEvent {
  seq: number;
  round: number;
  phase: Phase;
  type: DomainEventType;
  visibility: Visibility;
  payload: Record<string, unknown>;
}

export interface HostVoteInput {
  voterSeat: number;
  targetSeat: number | null;
}

/** Команда ведущего или игрока. Время приходит снаружи, если оно нужно. */
export type Command =
  | { type: 'next'; now?: number; deadlineAt?: number | null }
  | { type: 'skip'; now?: number }
  | { type: 'phase_timeout'; now: number }
  | { type: 'mafia_shot'; actorId: string; targetSeat: number | null }
  | { type: 'don_check'; actorId: string; targetSeat: number }
  | { type: 'sheriff_check'; actorId: string; targetSeat: number }
  | { type: 'doctor_heal'; actorId: string; targetSeat: number | null }
  | { type: 'nominate'; actorId: string; targetSeats: number[] }
  | { type: 'cast_vote'; actorId: string; targetSeat: number | null; abstain?: boolean }
  | { type: 'host_vote_result'; votes: HostVoteInput[]; now?: number }
  | { type: 'close_vote'; now?: number }
  | { type: 'pause'; paused: boolean }
  | { type: 'day_timer_start'; playerId: string | null; now: number }
  | { type: 'day_timer_stop' }
  | { type: 'day_timer_expire'; now: number }
  | {
      type: 'speech';
      actorId: string;
      kind: SpeechKind;
      targetSeat: number | null;
      text: string;
      phraseIds: string[];
      now?: number;
    }
  | { type: 'greeting_next'; now?: number; deadlineAt?: number | null }
  | { type: 'day_next'; now?: number; deadlineAt?: number | null }
  | { type: 'finish'; winner?: 'city' | 'mafia' }
  | { type: 'abort' };

export type ErrorCode =
  | 'E_PLAYER_COUNT'
  | 'E_NICK_INVALID'
  | 'E_COMPOSITION_INVALID'
  | 'E_SETTINGS_INVALID'
  | 'E_MODE_INVALID'
  | 'E_TARGET_INVALID'
  | 'E_FORBIDDEN'
  | 'E_NOT_YOUR_TURN'
  | 'E_ALREADY_ACTED'
  | 'E_ALREADY_VOTED'
  | 'E_PHASE_CLOSED'
  | 'E_VOTE_CLOSED'
  | 'E_STATE_INVALID';

export interface CommandError {
  code: ErrorCode;
  message: string;
}

export interface CommandResult {
  state: GameState;
  events: DomainEvent[];
  /** Ошибка команды; при ошибке игровые поля состояния не меняются. */
  error?: CommandError;
}

export interface CreateGameInput {
  players: Player[];
  settings?: Partial<Settings>;
  composition?: Composition;
  seed?: number;
  gameId?: string;
  now?: number;
}

export class DomainError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}
