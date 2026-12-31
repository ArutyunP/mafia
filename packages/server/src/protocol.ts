import type {
  BotProfile,
  CheckAnswer,
  Composition,
  Phase,
  Role,
  Settings,
  SpeechKind,
  Winner,
} from '@mafia/core';

/** Коды ошибок протокола §4.4.2 (шаг 2 использует подмножество). */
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

/** Успешный или ошибочный ответ на запрос клиента (Socket.IO ack). */
export type AckResult<T> = { ok: true; data: T } | { ok: false; error: ErrorPayload };

export type Ack<T> = (result: AckResult<T>) => void;

export interface PlayerView {
  id: string;
  nick: string;
  seat: number;
  connected: boolean;
  /** Встроенный бот: место занято серверным движком, сокета нет. */
  isBot: boolean;
  /** Профиль бота (только для ботов, v0.16, Б-45). */
  botProfile?: BotProfile;
}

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

/** `room:state` — публичное состояние комнаты без ролей (§4.4.2). */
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

export interface TeammateView {
  seat: number;
  nick: string;
  isDon: boolean;
}

/** Адресное сообщение роли; `teammates` — только мафии и только в `dealing`/`mafia_meet`. */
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

/** Смена фазы партии — широковещательное событие без ролей. */
export interface PhaseChangedPayload {
  phaseId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
  durationMs: number;
  /** Следующая фаза шага 3; null — переход появится на шаге 4. */
  nextPhase: Phase | null;
}

/** Повтор карты разрешён ведущим; уходит только владельцу. */
export interface RoleRepeatPayload {
  role: Role;
  roleName: string;
  grantedBy: 'host';
}

/** Экран «свои» — только живой мафии и дону в `mafia_meet`. */
export interface MafiaTeamPayload {
  teammates: TeammateView[];
  deadlineAt: number | null;
}

/** Запрос повторного просмотра — только ведущему. */
export interface CardRequestPayload {
  playerId: string;
  seat: number;
  nick: string;
  views: number;
  requestedAt: number;
}

/** Ведущий отказал в повторе — только запросившему игроку. */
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

/** Счётчик просмотров карт — только ведущему. */
export interface CardViewsPayload {
  gameId: string;
  limit: number;
  views: CardViewEntry[];
}

export interface GameStartedPayload {
  gameId: string;
  phase: Phase;
  roundNo: number;
  deadlineAt: number | null;
  composition: Composition;
  players: Array<{ id: string; nick: string; seat: number; isBot: boolean; botProfile?: BotProfile }>;
}

/** Одна комната в списке «Мои комнаты» ведущего (§4.11.5). */
export interface HostRoomSummary {
  /** Токен ведущего из локального списка браузера (возвращается без изменений). */
  token: string;
  code: string;
  status: 'open' | 'closed';
  phase: Phase | null;
  roundNo: number | null;
  /** Игроков в лобби/составе. */
  players: number;
  running: boolean;
  finished: boolean;
}

export interface HostRoomsPayload {
  rooms: HostRoomSummary[];
}

export interface ResumePlayerPayload extends JoinedPayload {
  /** Роль и текущая фаза при идущей партии; null — партия не начата. */
  role: RoleAssignedPayload | null;
  game: GameInfo | null;
  /** Просмотры карты: после перезагрузки первый показ считается повторным. */
  card: PlayerCardState | null;
  /** Сохранённое выбывание: экран P-10 восстанавливается после перезагрузки. */
  eliminated: PlayerEliminatedPayload | null;
}

export interface HostResumePayload {
  state: RoomStatePayload;
  /** Абсолютная ссылка для игроков (LAN-IP или BASE_URL); относительная — если origin не определён. */
  joinUrl: string;
}

export interface LeavePayload {
  left: true;
}

/** Ночное действие: какая подфаза и какая роль может его отправить. */
export type NightActionKind = 'mafia_shot' | 'don_check' | 'sheriff_check' | 'doctor_heal';

/** `action:options` — только актору текущей подфазы (§4.4.2, P-5). */
export interface ActionOptionsPayload {
  phaseId: string;
  phase: Phase;
  /** Номера живых мест, доступных для выбора (без имён). */
  seats: number[];
  /** Живые места, которые нельзя выбрать, с причиной в `disabledReasons`. */
  disabledSeats: number[];
  disabledReasons: Record<string, string>;
  /** Ники по местам — только в `playMode='remote'` (§4.4.3, П-2). */
  nickBySeat: Record<string, string> | null;
  canSkip: boolean;
  deadlineAt: number | null;
  /** Уже отправленный выбор в этой подфазе (для реконнекта и замены). */
  selectedSeat: number | null;
}

/** `action:accepted` — только актору. */
export interface ActionAcceptedPayload {
  phaseId: string;
  targetSeat: number | null;
}

/** `check:result` — только проверяющему (§4.1.4, Р-9/Р-10). */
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

/** `host:actions_state` — прогресс подфазы, только ведущему (§4.4.2). */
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

/** `host:night_result` — полная картина ночи, только ведущему (§4.4.2, H-5). */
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

/** `morning:result` — всем, без ролей (§4.4.2). */
export interface MorningResultPayload {
  killedSeat: number | null;
  healed: boolean;
}

/** Голос, введённый ведущим (H-6, `votingMode='host'`). */
export interface HostVoteBallot {
  voterSeat: number;
  targetSeat: number | null;
}

/**
 * `vote:state` — прогресс тура (§4.4.2). Ведущему уходят места и список
 * не проголосовавших, игрокам только счётчик (П-7, Г-8).
 */
export interface VoteStatePayload {
  ballotNo?: 1 | 2;
  doubleExile?: boolean;
  roundNo: number;
  /** null — цель любая из живых; массив — цель только среди выставленных или лидеров. */
  candidates: number[] | null;
  /** true — тур переголосования среди лидеров после равенства. */
  revote?: boolean;
  /** Номера живых мест — цели голосования (без ролей и ников). */
  seats: number[];
  /** Все живые игроки, которые голосуют в этом туре (для пульта ведущего). */
  voterSeats: number[];
  /** Живых в партии. */
  total: number;
  /** Сколько голосов уже учтено/введено. */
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

/**
 * `vote:speech` — оправдательная речь кандидата после равенства голосов.
 * Уходит всем: номера кандидатов и говорящего и так публичны после итога тура.
 */
export interface VoteSpeechPayload {
  /** Номер предстоящего тура переголосования. */
  roundNo: number;
  /** Места кандидатов по возрастанию. */
  candidates: number[];
  /** Место текущего говорящего; null — нет данных. */
  speakerSeat: number | null;
  speakerIndex: number;
  total: number;
  deadlineAt: number | null;
  durationSec: number;
  /** Только в `remote`: ники кандидатов по местам. */
  nickBySeat: Record<string, string> | null;
}

/** Выставление кандидата живым игроком в дневной фазе (§4.1.7а). */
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

/** `speech` — реплика бота в общей ленте (§4.11.3). */
export interface SpeechPayload {
  seat: number;
  nick: string;
  kind: SpeechKind;
  targetSeat: number | null;
  text: string;
  phraseIds: string[];
  at: number;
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

/** `mafia:hint` — адресная подсказка дона живой мафии-человеку (Б-12). */
export interface MafiaHintPayload {
  targetSeat: number;
  text: string;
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
  /** Момент окончания речи (при паузе — прежний). */
  endsAt: number | null;
  paused: boolean;
  expired: boolean;
  durationSec: number;
}

/** `day:speaker` — игрокам: только номер говорящего, без отсчёта (Д-Т7). */
export interface DaySpeakerPayload {
  speakerSeat: number | null;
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

/** `player:eliminated` — всем; роль только при `revealEliminatedRole = true` (AC-10). */
export interface PlayerEliminatedPayload {
  seat: number;
  cause: 'night' | 'vote';
  roundNo: number;
  role?: Role;
}

/** `game:finished` — всем; раскрытие ролей на финале (§4.4.2). */
export interface GameFinishedPayload {
  winner: Winner;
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

/** Итог одной завершённой партии комнаты; после рестарта читается из БД. */
export interface GameSummary {
  gameId: string;
  number: number;
  winner: Winner;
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

/** `stats:game` и `/api/games/:code/summary` — история комнаты (H-9). */
export interface RoomSummaryPayload {
  code: string;
  games: GameSummary[];
  /** Агрегат по никам, встречавшимся в партиях этой комнаты. */
  nicks: NickStatsPayload[];
}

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
  'host:card_grant': (payload: { playerId: string }, ack: Ack<CardViewsPayload>) => void;
  'host:card_deny': (payload: { playerId: string }, ack: Ack<CardViewsPayload>) => void;
  'action:submit': (
    payload: { phaseId?: string; targetSeat: number | null },
    ack: Ack<ActionAcceptedPayload>,
  ) => void;
  'room:join': (payload: { code: string; nick: string }, ack: Ack<JoinedPayload>) => void;
  'player:resume': (ack: Ack<ResumePlayerPayload>) => void;
  'room:leave': (ack: Ack<LeavePayload>) => void;
  'room:state': (ack: Ack<RoomStatePayload>) => void;
  'card:reveal': (
    payload: { mode: CardViewMode; holdMs: number },
    ack: Ack<CardRevealResult>,
  ) => void;
  'card:request_repeat': (ack: Ack<CardRequestResult>) => void;
  'stats:game': (payload: { code: string }, ack: Ack<RoomSummaryPayload>) => void;
  'stats:nick': (payload: { nick: string }, ack: Ack<NickStatsPayload>) => void;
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
  /** Итоги подтверждены ведущим: все возвращаются в лобби (шаг 9). */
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
