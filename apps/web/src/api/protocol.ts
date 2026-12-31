/**
 * Типы протокола §4.4.2, используемые клиентом лобби.
 *
 * Источник истины — `packages/server/src/protocol.ts`. Клиент не импортирует
 * серверный пакет (он тянет Node-зависимости), поэтому нужное подмножество
 * продублировано осознанно; при расхождении правится вместе с сервером.
 */

export type Role = 'civilian' | 'mafia' | 'don' | 'sheriff' | 'doctor';

/** Профиль бота (v0.16, Б-45). */
export type BotProfile = 'novice' | 'analyst' | 'aggressor';

export type Phase =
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
  | 'finished'
  | 'night_intro'
  | 'mafia_meet'
  | 'mafia_shot'
  | 'don_check'
  | 'sheriff_check'
  | 'doctor_heal'
  | 'night_resolve';

export type PlayMode = 'local' | 'remote';
export type VotingMode = 'host' | 'app';

export interface Settings {
  playMode: PlayMode;
  votingMode: VotingMode;
  dayTimerSec: number;
  revealEliminatedRole: boolean;
  highlightAction: boolean;
  vibration: boolean;
  /** Этап 1.3: знакомство и день идут по очереди ходов. */
  turnMode?: boolean;
}

/** `mafia` — общее число чёрных, включая дона (§4.2.2). */
export interface Composition {
  mafia: number;
  don: number;
  sheriff: number;
  doctor: number;
  civilian: number;
}

export type ServerErrorCode =
  | 'E_BAD_CODE'
  | 'E_ROOM_FULL'
  | 'E_GAME_STARTED'
  | 'E_NICK_INVALID'
  | 'E_PLAYER_COUNT'
  | 'E_NOT_YOUR_TURN'
  | 'E_PHASE_CLOSED'
  | 'E_ALREADY_ACTED'
  | 'E_ALREADY_VOTED'
  | 'E_VOTE_CLOSED'
  | 'E_TARGET_INVALID'
  | 'E_COMPOSITION_INVALID'
  | 'E_SETTINGS_INVALID'
  | 'E_MODE_INVALID'
  | 'E_FORBIDDEN'
  | 'E_RATE_LIMIT'
  | 'E_NOT_FOUND'
  | 'E_CARD_LIMIT_REACHED'
  | 'E_STATE_INVALID'
  | 'E_SERVER';

export interface ErrorPayload {
  code: ServerErrorCode;
  message: string;
  details?: string[];
}

export type AckResult<T> = { ok: true; data: T } | { ok: false; error: ErrorPayload };
export type Ack<T> = (result: AckResult<T>) => void;

export interface PlayerView {
  id: string;
  nick: string;
  seat: number;
  connected: boolean;
  isBot?: boolean;
  /** Профиль бота (только для ботов, v0.16, Б-45). */
  botProfile?: BotProfile;
}

/** Виды реплик ботов (§4.11.3, P26–P46). */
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

export interface MeView {
  id: string;
  seat: number | null;
  isHost: boolean;
}

export interface GameInfo {
  gameId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
}

/** Публичное состояние комнаты без ролей. */
export interface RoomStatePayload {
  code: string;
  status: 'open' | 'closed';
  settings: Settings;
  compositionPreview: Composition;
  compositionWarnings: string[];
  players: PlayerView[];
  me: MeView | null;
  game: GameInfo | null;
}

export interface RoomCreatedPayload {
  code: string;
  joinUrl: string;
  hostToken: string;
}

export interface JoinedPayload {
  playerToken: string;
  state: RoomStatePayload;
}

export interface HostResumePayload {
  state: RoomStatePayload;
  /** Абсолютная ссылка для игроков (LAN-IP или BASE_URL); относительная — если origin не определён. */
  joinUrl: string;
}

export interface TeammateView {
  seat: number;
  nick: string;
  isDon: boolean;
}

export interface RoleAssignedPayload {
  role: Role;
  roleName: string;
  teammates?: TeammateView[];
}

export type CardViewMode = 'first' | 'repeat';

/** Состояние карты игрока для восстановления после перезагрузки. */
export interface PlayerCardState {
  views: number;
  limit: number;
  granted: boolean;
  pending: boolean;
  canRequest: boolean;
  retryAfterMs: number;
}

export interface CardRevealResult {
  mode: CardViewMode;
  views: number;
  limit: number;
}

export interface CardRequestResult {
  status: 'pending' | 'granted';
  retryAfterMs: number;
}

export interface PhaseChangedPayload {
  phaseId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
  durationMs: number;
  nextPhase: Phase | null;
}

export type CheckAnswer = 'mafia' | 'civilian' | 'sheriff' | 'not_sheriff';

export type NightActionKind = 'mafia_shot' | 'don_check' | 'sheriff_check' | 'doctor_heal';

/** `action:options` — только актору текущей ночной подфазы. */
export interface ActionOptionsPayload {
  phaseId: string;
  phase: Phase;
  /** Номера живых мест, доступных для выбора (без имён). */
  seats: number[];
  disabledSeats: number[];
  disabledReasons: Record<string, string>;
  nickBySeat: Record<string, string> | null;
  canSkip: boolean;
  deadlineAt: number | null;
  selectedSeat: number | null;
}

/** `action:accepted` — подтверждение выбора только актору. */
export interface ActionAcceptedPayload {
  phaseId: string;
  targetSeat: number | null;
}

/** `check:result` — ответ проверки только проверяющему. */
export interface CheckResultPayload {
  phaseId: string;
  targetSeat: number;
  answer: CheckAnswer;
}

export interface HostActionEntry {
  seat: number;
  nick: string;
  role: Role;
  done: boolean;
  targetSeat: number | null;
  answer: CheckAnswer | null;
}

/** Вид ночного действия в совете бота ведущему (v0.17, Б-47). */
export type HostActionAdviceAction = 'shoot' | 'check' | 'heal';

/** Рекомендация бота ведущему в `votingMode='host'` (v0.17, Б-46, Б-47). */
export interface HostActionRecommendation {
  playerId: string;
  seat: number;
  nick: string;
  action: HostActionAdviceAction;
  targetSeat: number | null;
  text: string;
}

/** `host:actions_state` — прогресс подфазы, только ведущему. */
export interface HostActionsStatePayload {
  phaseId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
  expected: HostActionEntry[];
  doneCount: number;
  waitingCount: number;
  /** Живые места партии — для выбора цели ведущим (v0.17). */
  aliveSeats?: number[];
  /** Советы ботов в `votingMode='host'` (v0.17, Б-46). */
  recommendations?: HostActionRecommendation[];
}

export interface NightVoteSummary {
  actorSeat: number;
  targetSeat: number | null;
}

export interface NightCheckSummary {
  kind: 'don_check' | 'sheriff_check';
  actorSeat: number;
  targetSeat: number;
  answer: CheckAnswer;
}

/** `host:night_result` — полная картина ночи, только ведущему. */
export interface NightResultPayload {
  phaseId: string;
  roundNo: number;
  shotSeat: number | null;
  killedSeat: number | null;
  healedSeat: number | null;
  healed: boolean;
  cancelled: boolean;
  tie: boolean;
  missed: boolean;
  donDecided: boolean;
  votes: NightVoteSummary[];
  checks: NightCheckSummary[];
}

/** `morning:result` — итог ночи для всех, без ролей. */
export interface MorningResultPayload {
  killedSeat: number | null;
  healed: boolean;
}

/** Голос, введённый ведущим (H-6, `votingMode='host'`). */
export interface HostVoteBallot {
  voterSeat: number;
  targetSeat: number | null;
}

/** `vote:state` — прогресс тура; ведущему места, игрокам только счётчик. */
export interface VoteStatePayload {
  ballotNo?: 1 | 2;
  doubleExile?: boolean;
  roundNo: number;
  /** null — цели — все живые; массив — целью может быть только выставленный или лидер переголосования. */
  candidates: number[] | null;
  /** true — тур переголосования среди лидеров после равенства. */
  revote?: boolean;
  /** Номера живых мест — цели голосования (без ролей и ников). */
  seats: number[];
  /** Кто может голосовать в этом туре (для пульта ведущего). */
  voterSeats: number[];
  total: number;
  votedCount: number;
  deadlineAt: number | null;
  closed: boolean;
  /** Только ведущему. */
  votedSeats?: number[];
  /** Только ведущему: кого ещё ждём. */
  notVotedSeats?: number[];
  /** Только игроку: отдал ли он голос в этом туре. */
  youVoted?: boolean;
  /** Только игроку в remote: ники по местам (номеров на столе нет, UI-5). */
  nickBySeat?: Record<string, string> | null;
}

/** Подтверждение принятого голоса (`vote:cast`). */
export interface VoteCastPayload {
  roundNo: number;
  targetSeat: number | null;
  abstain: boolean;
}

/** `day:timer` — только ведущему (§4.1.8, H-7); speakerSeat=null — таймер снят. */
export interface DayTimerPayload {
  speakerSeat: number | null;
  endsAt: number | null;
  paused: boolean;
  expired: boolean;
  durationSec: number;
}

/** `day:speaker` — игрокам: только номер говорящего, без отсчёта (Д-Т7). */
export interface DaySpeakerPayload {
  speakerSeat: number | null;
}

/** `vote:speech` — оправдательная речь кандидата после равенства голосов. */
export interface VoteSpeechPayload {
  /** Номер предстоящего тура переголосования. */
  roundNo: number;
  candidates: number[];
  speakerSeat: number | null;
  speakerIndex: number;
  total: number;
  deadlineAt: number | null;
  durationSec: number;
  /** Только в `remote`: ники кандидатов по местам. */
  nickBySeat: Record<string, string> | null;
}

/** Выставление кандидата живым игроком в дневной фазе. */
export interface NominationView {
  voterSeat: number;
  targetSeats: number[];
}

/** `day:nominations` — все выставления дня и итоговый список кандидатов. */
export interface NominationsPayload {
  /** Уникальные выставленные места по возрастанию. */
  candidates: number[];
  /** Живые места по возрастанию — из кого можно выбирать. */
  aliveSeats?: number[];
  nominations: NominationView[];
  /** Только игроку: его текущий выбор; null — ещё не выставлял. */
  you?: number[] | null;
  /** Только игроку в remote: ники по местам. */
  nickBySeat?: Record<string, string> | null;
}

/** `day:defense` — оправдательная речь выставленного кандидата (по 30 с каждому). */
export interface DefensePayload {
  candidates: number[];
  speakerSeat: number | null;
  speakerIndex: number;
  total: number;
  deadlineAt: number | null;
  durationSec: number;
  nickBySeat: Record<string, string> | null;
}

/** `last_word` — последнее слово изгнанного голосованием (§4.11.4). */
export interface LastWordPayload {
  seat: number;
  nick: string;
  deadlineAt: number | null;
  durationSec: number;
}

/** `greeting:turn` — очередь знакомства (этап 1.3, Д-1…Д-3). */
export interface GreetingTurnPayload {
  roundNo: number;
  mode: 'intro' | 'ready' | 'discussion';
  speakers: number[];
  speakerSeat: number | null;
  speakerNick: string | null;
  index: number;
  total: number;
  deadlineAt: number | null;
}

/** `day:turn` — очередь дневных ходов (этап 1.3, Д-5…Д-7). */
export interface DayTurnPayload {
  roundNo: number;
  speakers: number[];
  speakerSeat: number | null;
  speakerNick: string | null;
  index: number;
  total: number;
  isLast: boolean;
}

/** `speech` — реплика в общей ленте (§4.11.3): боты и фразы чата игроков. */
export interface SpeechPayload {
  seat: number;
  nick: string;
  kind: SpeechKind;
  targetSeat: number | null;
  text: string;
  phraseIds: string[];
  at: number;
}

/** `mafia:hint` — подсказка дона живой мафии-человеку (Б-12). */
export interface MafiaHintPayload {
  targetSeat: number;
  text: string;
}

/** Одна комната в списке «Мои комнаты» ведущего (§4.11.5). */
export interface HostRoomSummary {
  token: string;
  code: string;
  status: 'open' | 'closed';
  phase: Phase | null;
  roundNo: number | null;
  players: number;
  running: boolean;
  finished: boolean;
}

export interface HostRoomsPayload {
  rooms: HostRoomSummary[];
}

/** `vote:result` — всем: только итоги по местам, кто за кого — нет (Г-8). */
export interface VoteResultPayload {
  doubleExileQueued?: boolean;
  roundNo: number;
  eliminatedSeat: number | null;
  tallies: Array<{ seat: number; count: number }>;
  tie: boolean;
  /** true — тур закончился равенством и будет переголосование среди лидеров. */
  revote: boolean;
  /** true — после изгнания партия продолжается последним словом (30 с, §4.11.4). */
  lastWord?: boolean;
}

/** `player:eliminated` — всем; роль только при `revealEliminatedRole`. */
export interface PlayerEliminatedPayload {
  seat: number;
  cause: 'night' | 'vote';
  roundNo: number;
  role?: Role;
}

export interface GameFinishedPayload {
  winner: 'city' | 'mafia' | 'aborted';
  gameId: string;
  /** Длительность партии в секундах (H-8). */
  durationSec: number;
  roles: Array<{
    seat: number;
    nick: string;
    role: Role;
    alive: boolean;
    eliminatedAtRound: number | null;
  }>;
}

/** Один игрок в сохранённом итоге партии (H-9, §4.3). */
export interface GameSummaryPlayer {
  seat: number;
  nick: string;
  role: Role;
  alive: boolean;
  eliminatedAtRound: number | null;
  /** Партия выиграна этим игроком. */
  win: boolean;
}

/** Итог одной завершённой партии комнаты; читается из БД после рестарта. */
export interface GameSummary {
  gameId: string;
  number: number;
  winner: 'city' | 'mafia' | 'aborted';
  durationSec: number;
  startedAt: number;
  finishedAt: number | null;
  roles: GameSummaryPlayer[];
}

/** Агрегат по нику (lower + trim) за всё время; ники не уникальны. */
export interface NickStatsPayload {
  nick: string;
  games: number;
  wins: number;
  asMafia: number;
  asCity: number;
  lastSeenAt: number;
}

/** `/api/games/:code/summary` — история комнаты и агрегат по её никам (H-9). */
export interface RoomSummaryPayload {
  code: string;
  games: GameSummary[];
  nicks: NickStatsPayload[];
}

export interface RoleRepeatPayload {
  role: Role;
  roleName: string;
  grantedBy: 'host';
}

export interface MafiaTeamPayload {
  teammates: TeammateView[];
  deadlineAt: number | null;
}

export interface CardRequestPayload {
  playerId: string;
  seat: number;
  nick: string;
  views: number;
  requestedAt: number;
}

export interface CardDeniedPayload {
  reason: 'host_denied';
}

export interface CardViewEntry {
  playerId: string;
  seat: number;
  nick: string;
  views: number;
  lastMode: CardViewMode | null;
  lastViewedAt: number | null;
  pendingRequest: boolean;
}

export interface CardViewsPayload {
  gameId: string;
  limit: number;
  views: CardViewEntry[];
}

export interface ResumePlayerPayload extends JoinedPayload {
  role: RoleAssignedPayload | null;
  game: GameInfo | null;
  card: PlayerCardState | null;
  /** Сохранённое выбывание: экран P-10 восстанавливается после перезагрузки. */
  eliminated: PlayerEliminatedPayload | null;
}

export interface GameStartedPayload {
  gameId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
  composition: Composition;
  players: Array<{
    id: string;
    nick: string;
    seat: number;
    isBot?: boolean;
    botProfile?: BotProfile;
  }>;
}

export interface LeavePayload {
  left: true;
}

export interface PlayerJoinedPayload {
  player: PlayerView;
}

export interface PlayerLeftPayload {
  playerId: string;
  seat: number;
  nick: string;
}

export interface PlayerConnectionPayload {
  playerId: string;
  seat: number;
  connected: boolean;
}

/** События клиента, зарегистрированные на шаге 2 (§4.4.1). */
export interface ClientToServerEvents {
  'host:create': (ack: Ack<RoomCreatedPayload>) => void;
  'host:resume': (ack: Ack<HostResumePayload>) => void;
  'host:rooms': (payload: { tokens: string[] }, ack: Ack<HostRoomsPayload>) => void;
  'host:add_bot': (
    payload: { nick?: string; profile?: BotProfile } | undefined,
    ack: Ack<RoomStatePayload>,
  ) => void;
  'host:set_bot_profile': (
    payload: { playerId: string; profile: BotProfile },
    ack: Ack<RoomStatePayload>,
  ) => void;
  'host:abort': (ack: Ack<RoomStatePayload>) => void;
  'host:kick': (payload: { playerId: string }, ack: Ack<RoomStatePayload>) => void;
  'host:start': (ack: Ack<GameStartedPayload>) => void;
  'host:new_game': (ack: Ack<RoomStatePayload>) => void;
  'host:set_settings': (payload: { patch: Partial<Settings> }, ack: Ack<RoomStatePayload>) => void;
  'host:set_composition': (
    payload: Composition,
    ack: Ack<{ state: RoomStatePayload; warnings: string[] }>,
  ) => void;
  'host:reorder': (payload: { order: string[] }, ack: Ack<RoomStatePayload>) => void;
  'host:next': (ack: Ack<PhaseChangedPayload>) => void;
  'host:greeting_next': (ack: Ack<PhaseChangedPayload>) => void;
  'host:day_next': (ack: Ack<PhaseChangedPayload>) => void;
  /** Этап 1.3.1: текущий говорящий сам завершает свой ход в дне. */
  'day:pass': (ack: Ack<PhaseChangedPayload>) => void;
  'speech:phrase': (
    payload: { phraseId: string; targetSeat: number | null },
    ack: Ack<SpeechPayload>,
  ) => void;
  'action:state': (ack: Ack<ActionOptionsPayload | null>) => void;
  'host:override_action': (
    payload: { phaseId: string; playerId: string; targetSeat: number | null },
    ack: Ack<HostActionsStatePayload>,
  ) => void;
  'host:vote_result': (
    payload: { roundNo: number; votes: HostVoteBallot[] },
    ack: Ack<VoteResultPayload>,
  ) => void;
  'vote:cast': (
    payload: { roundNo: number; targetSeat: number | null; abstain: boolean },
    ack: Ack<VoteCastPayload>,
  ) => void;
  'vote:close': (payload: { roundNo: number }, ack: Ack<VoteResultPayload>) => void;
  'day:nominate': (payload: { targetSeats: number[] }, ack: Ack<NominationsPayload>) => void;
  'day:timer:start': (
    payload: { playerId: string | null },
    ack: Ack<DayTimerPayload | null>,
  ) => void;
  'day:timer:stop': (ack: Ack<DayTimerPayload | null>) => void;
  'action:submit': (
    payload: { phaseId?: string; targetSeat: number | null },
    ack: Ack<ActionAcceptedPayload>,
  ) => void;
  'host:card_grant': (payload: { playerId: string }, ack: Ack<CardViewsPayload>) => void;
  'host:card_deny': (payload: { playerId: string }, ack: Ack<CardViewsPayload>) => void;
  'room:join': (payload: { code: string; nick: string }, ack: Ack<JoinedPayload>) => void;
  'player:resume': (ack: Ack<ResumePlayerPayload>) => void;
  'room:leave': (ack: Ack<LeavePayload>) => void;
  'room:state': (ack: Ack<RoomStatePayload>) => void;
  'card:reveal': (
    payload: { mode: CardViewMode; holdMs: number },
    ack: Ack<CardRevealResult>,
  ) => void;
  'card:request_repeat': (ack: Ack<CardRequestResult>) => void;
}

export interface ServerToClientEvents {
  'room:created': (payload: RoomCreatedPayload) => void;
  'room:state': (payload: RoomStatePayload) => void;
  'player:joined': (payload: PlayerJoinedPayload) => void;
  'player:left': (payload: PlayerLeftPayload) => void;
  'player:connection': (payload: PlayerConnectionPayload) => void;
  'role:assigned': (payload: RoleAssignedPayload) => void;
  'role:repeat': (payload: RoleRepeatPayload) => void;
  'game:started': (payload: GameStartedPayload) => void;
  /** Ведущий подтвердил итоги: все возвращаются в лобби (шаг 9). */
  'game:new': () => void;
  'phase:changed': (payload: PhaseChangedPayload) => void;
  'mafia:team': (payload: MafiaTeamPayload) => void;
  'action:options': (payload: ActionOptionsPayload) => void;
  'action:accepted': (payload: ActionAcceptedPayload) => void;
  'check:result': (payload: CheckResultPayload) => void;
  'host:actions_state': (payload: HostActionsStatePayload) => void;
  'host:night_result': (payload: NightResultPayload) => void;
  'morning:result': (payload: MorningResultPayload) => void;
  'vote:state': (payload: VoteStatePayload) => void;
  'vote:result': (payload: VoteResultPayload) => void;
  'vote:speech': (payload: VoteSpeechPayload) => void;
  'day:nominations': (payload: NominationsPayload) => void;
  'day:defense': (payload: DefensePayload) => void;
  'last_word': (payload: LastWordPayload) => void;
  'speech': (payload: SpeechPayload) => void;
  'mafia:hint': (payload: MafiaHintPayload) => void;
  'day:timer': (payload: DayTimerPayload) => void;
  'day:speaker': (payload: DaySpeakerPayload) => void;
  'greeting:turn': (payload: GreetingTurnPayload) => void;
  'day:turn': (payload: DayTurnPayload) => void;
  'player:eliminated': (payload: PlayerEliminatedPayload) => void;
  'game:finished': (payload: GameFinishedPayload) => void;
  'game:aborted': (payload: { reason: string }) => void;
  'card:request': (payload: CardRequestPayload) => void;
  'card:denied': (payload: CardDeniedPayload) => void;
  'host:card_views': (payload: CardViewsPayload) => void;
  error: (payload: ErrorPayload) => void;
}
