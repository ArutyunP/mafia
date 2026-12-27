import { isMafiaRole, type GamePlayer, type GameState, type SpeechKind } from '@mafia/core';
import type { GameService } from './game-service.js';
import { actorsForPhase } from './night-actions.js';

type Timer = ReturnType<typeof setTimeout>;

export interface BotServiceOptions {
  /** Задержка перед репликой шерифа в дне и голосом бота, мс. */
  dayAnnounceDelayMs?: number;
  voteDelayMs?: number;
  /** За сколько до дедлайна бот-мафия перестаёт ждать человека. */
  waitMarginMs?: number;
  random?: () => number;
  now?: () => number;
}

/** Текст и цепочка фраз для реплики бота (§4.6.2, P26–P33). */
export function speechScript(kind: SpeechKind, targetSeat: number | null): { text: string; phraseIds: string[] } {
  const number = targetSeat === null ? null : `n${String(targetSeat).padStart(2, '0')}`;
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
): { kind: SpeechKind; targetSeat: number; text: string; phraseIds: string[] } {
  const textParts: string[] = [];
  const phraseIds: string[] = [];
  checks.forEach((check, index) => {
    const number = `n${String(check.targetSeat).padStart(2, '0')}`;
    const mafia = check.answer === 'mafia';
    const verdict = mafia ? 'он мафия' : 'он мирный';
    const prefix =
      index === 0
        ? `Я шериф. Ночью я проверил игрока ${check.targetSeat}`
        : `Я также проверил игрока ${check.targetSeat}`;
    textParts.push(`${prefix} — ${verdict}.`);
    phraseIds.push(index === 0 ? 'P26' : 'P35', number, mafia ? 'P27' : 'P28');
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
 * Серверный движок встроенных ботов (§4.11.2): ночные ходы, голоса и реплики.
 * Ничего не хранит между тиками, кроме таймеров: все знания берутся из
 * состояния и журнала партии, поэтому переживает рестарт сервера.
 */
export class BotService {
  private readonly timers = new Map<string, Set<Timer>>();
  private readonly dayAnnounceDelayMs: number;
  private readonly voteDelayMs: number;
  private readonly waitMarginMs: number;
  private readonly now: () => number;
  private unsubscribe: Array<() => void> = [];

  constructor(
    private readonly gameService: GameService,
    options: BotServiceOptions = {},
  ) {
    this.dayAnnounceDelayMs = options.dayAnnounceDelayMs ?? 2000;
    this.voteDelayMs = options.voteDelayMs ?? 1500;
    this.waitMarginMs = options.waitMarginMs ?? 7000;
    this.now = options.now ?? Date.now;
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
    for (const roomId of [...this.timers.keys()]) {
      this.clearRoom(roomId);
    }
    for (const unsubscribe of this.unsubscribe) {
      unsubscribe();
    }
    this.unsubscribe = [];
  }

  /** Перепланировать действия ботов в комнате (вызывается на смену фазы и рестарт). */
  kick(roomId: string): void {
    this.clearRoom(roomId);
    const ctx = this.gameService.botContext(roomId);
    if (!ctx) {
      return;
    }
    const { state, code } = ctx;
    const bots = state.players.filter((player) => player.isBot);
    if (bots.length === 0) {
      return;
    }
    const now = this.now();
    const deadline = state.deadlineAt;

    switch (state.phase) {
      case 'mafia_shot':
        this.planMafiaShot(roomId, code, state);
        break;
      case 'don_check':
      case 'sheriff_check':
      case 'doctor_heal':
        this.schedule(roomId, 250, () => this.actNightRole(roomId, code));
        break;
      case 'day': {
        const pendingChecks = this.unannouncedSheriffChecks(state);
        const delay =
          deadline === null
            ? this.dayAnnounceDelayMs
            : Math.max(0, Math.min(this.dayAnnounceDelayMs, deadline - now - 500));
        if (pendingChecks.length > 0) {
          this.schedule(roomId, delay, () => this.speakDayFind(roomId, code));
        }
        // Боты выставляют кандидатов после того, как шериф успел объявить проверку.
        this.schedule(roomId, delay + (pendingChecks.length > 0 ? 80 : 0), () =>
          this.nominateBots(roomId, code),
        );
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
      case 'vote_speech':
      case 'last_word':
        this.schedule(roomId, 150, () => this.speakInSpeechPhase(roomId, code));
        break;
      default:
        break;
    }
  }

  // ----- ночь -----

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

  /** Общая цель ботов-мафии без подсказки дона. */
  private commonShotTarget(state: GameState): number | null {
    const targets = state.players
      .filter((player) => player.alive && !isMafiaRole(player.role))
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    if (targets.length === 0) {
      return null;
    }
    const index = hash(`${state.phaseId}:shot`) % targets.length;
    return targets[index] ?? null;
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
    if (kind === 'doctor_heal') {
      const forbiddenSeat = this.forbiddenHealSeat(state);
      const revealedSheriff = this.revealedSheriff(state);
      if (
        revealedSheriff &&
        revealedSheriff.alive &&
        revealedSheriff.seat !== forbiddenSeat
      ) {
        return revealedSheriff.seat;
      }
      const candidates = alive.filter((player) => player.seat !== forbiddenSeat);
      if (candidates.length === 0) {
        return null;
      }
      // Себя лечит охотнее, но не всегда: иначе доктор слишком предсказуем.
      if (actor.seat !== forbiddenSeat && hash(`${state.phaseId}:doc`) % 2 === 0) {
        return actor.seat;
      }
      return candidates[hash(`${state.phaseId}:doc:${actor.seat}`) % candidates.length]!.seat;
    }
    const checkKind = kind === 'don_check' ? 'don_check' : 'sheriff_check';
    const checked = new Set(this.checkHistory(state, checkKind).map((record) => record.targetSeat));
    const candidates = alive.filter((player) => player.seat !== actor.seat && !isMafiaRole(player.role));
    const fresh = candidates.filter((player) => !checked.has(player.seat));
    const pool = fresh.length > 0 ? fresh : candidates;
    if (pool.length === 0) {
      return null;
    }
    return pool[hash(`${state.phaseId}:${kind}:${actor.seat}`) % pool.length]!.seat;
  }

  // ----- день и речи -----

  /**
   * Проверки шерифа, о которых он ещё публично не сообщал (любой результат —
   * и мафия, и мирный). Уже объявленные распознаются по `phraseIds` реплик
   * (`P26/P35` + `nNN` + `P27/P28`), поэтому повторного объявления нет.
   */
  private unannouncedSheriffChecks(state: GameState): CheckRecord[] {
    const sheriff = state.players.find((player) => player.role === 'sheriff');
    if (!sheriff) {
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
        if ((token === 'P26' || token === 'P35') && index + 2 < phraseIds.length) {
          const seatMatch = /^n(\d+)$/.exec(phraseIds[index + 1] ?? '');
          const verdict = phraseIds[index + 2];
          if (seatMatch && (verdict === 'P27' || verdict === 'P28')) {
            announced.add(key(Number(seatMatch[1]), verdict === 'P27' ? 'mafia' : 'civilian'));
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
    if (pending.length === 0) {
      return;
    }
    // Днём шериф объявляет новые проверки: и найденную мафию, и мирного.
    const script = sheriffReportScript(pending);
    this.speak(roomId, code, sheriff, script.kind, script.targetSeat, script);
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
      if (speaker?.isBot) {
        this.speakAsLeaving(roomId, code, state, speaker);
      }
      return;
    }
    if (state.phase === 'defense' && state.defense) {
      const speakerId = state.defense.candidates[state.defense.speakerIndex];
      const speaker = state.players.find((player) => player.id === speakerId);
      if (speaker?.isBot && speaker.alive) {
        this.speakAsLeaving(roomId, code, state, speaker);
      }
      return;
    }
    if (state.phase === 'vote_speech' && state.voteSpeech) {
      const speakerId = state.voteSpeech.candidates[state.voteSpeech.speakerIndex];
      const speaker = state.players.find((player) => player.id === speakerId);
      if (speaker?.isBot && speaker.alive) {
        this.speakAsLeaving(roomId, code, state, speaker);
      }
    }
  }

  /** Реплика бота-кандидата или изгнанного: вскрытие положительной роли или ложь отрицательной. */
  private speakAsLeaving(
    roomId: string,
    code: string,
    state: GameState,
    speaker: GamePlayer,
  ): void {
    const phaseStart = state.log.map((event) => event.type).lastIndexOf('phase_changed');
    const spokenKinds = new Set(
      state.log
        .slice(phaseStart + 1)
        .filter((event) => event.type === 'player_speech' && event.payload.actorId === speaker.id)
        .map((event) => event.payload.kind as SpeechKind),
    );
    if (isMafiaRole(speaker.role)) {
      if (spokenKinds.size > 0) {
        return;
      }
      if (state.phase === 'last_word') {
        // Последнее слово: мафия до конца лжёт о роли (Б-17).
        const lies: SpeechKind[] = ['lie_doctor', 'lie_sheriff', 'lie_civilian'];
        const kind = lies[hash(`${state.phaseId}:${speaker.id}:lie`) % lies.length]!;
        this.speak(roomId, code, speaker, kind, null);
        return;
      }
      // Оправдание в defense/vote_speech: мафия просто заявляет, что она мирная,
      // без «Я ошибся» — раньше она ничего не утверждала.
      this.speak(roomId, code, speaker, 'claim_civilian', null);
      return;
    }
    if (speaker.role === 'sheriff') {
      if (
        spokenKinds.has('sheriff_reveal') ||
        spokenKinds.has('sheriff_found_mafia') ||
        spokenKinds.has('sheriff_found_civilian')
      ) {
        return;
      }
      const checks = this.checkHistory(state, 'sheriff_check').filter(
        (record) =>
          (record.answer === 'mafia' || record.answer === 'civilian') &&
          state.players.some((player) => player.seat === record.targetSeat),
      );
      if (checks.length === 0) {
        this.speak(roomId, code, speaker, 'sheriff_reveal', null);
        return;
      }
      // Шериф-бот называет всех, кого успел проверить, и результат каждой проверки.
      const script = sheriffReportScript(checks);
      this.speak(roomId, code, speaker, script.kind, script.targetSeat, script);
      return;
    }
    if (speaker.role === 'doctor' && !spokenKinds.has('doctor_reveal')) {
      this.speak(roomId, code, speaker, 'doctor_reveal', null);
    }
  }

  private speak(
    roomId: string,
    code: string,
    speaker: GamePlayer,
    kind: SpeechKind,
    targetSeat: number | null,
    script?: { text: string; phraseIds: string[] },
  ): void {
    const { text, phraseIds } = script ?? speechScript(kind, targetSeat);
    try {
      this.gameService.speak(roomId, code, speaker.id, kind, targetSeat, text, phraseIds);
    } catch {
      // Реплика уже произнесена или фаза закрыта.
    }
  }

  // ----- выставление кандидатов -----

  /**
   * Боты выставляют кандидатов днём (§4.1.7а): шериф — найденную мафию,
   * мафия и дон — раскрытого шерифа или обвинённого, горожане — с 80%-й
   * вероятностью верят раскрывшемуся шерифу и выставляют его цель.
   */
  private nominateBots(roomId: string, code: string): void {
    const ctx = this.gameService.botContext(roomId);
    if (!ctx || ctx.state.phase !== 'day') {
      return;
    }
    const { state } = ctx;
    const nominated = new Set(state.nominations.map((nomination) => nomination.voterId));
    const info = {
      revealed: this.revealedSheriff(state),
      accused: this.publicAccusedSeat(state),
      knownSheriff: this.knownSheriffSeat(state),
    };
    for (const bot of state.players) {
      if (!bot.isBot || !bot.alive || nominated.has(bot.id)) {
        continue;
      }
      const targetSeats = this.nominationTargetsFor(state, bot, info);
      try {
        this.gameService.nominate(roomId, code, bot.id, targetSeats);
      } catch {
        // Фаза уже сменилась или бот уже выставил — следующий тик пересчитает.
      }
    }
  }

  private nominationTargetsFor(
    state: GameState,
    bot: GamePlayer,
    info: { revealed: GamePlayer | null; accused: number | null; knownSheriff: number | null },
  ): number[] {
    const isValid = (seat: number | null): seat is number =>
      seat !== null &&
      seat !== bot.seat &&
      state.players.some((player) => player.seat === seat && player.alive) &&
      seat !== bot.seat;
    if (isMafiaRole(bot.role)) {
      if (isValid(info.knownSheriff) && !this.isMafiaSeat(state, info.knownSheriff)) {
        return [info.knownSheriff];
      }
      if (info.revealed && info.revealed.alive && isValid(info.revealed.seat)) {
        return [info.revealed.seat];
      }
      if (isValid(info.accused) && !this.isMafiaSeat(state, info.accused)) {
        return [info.accused];
      }
      const targets = state.players
        .filter((player) => player.alive && player.seat !== bot.seat && !isMafiaRole(player.role))
        .map((player) => player.seat)
        .sort((left, right) => left - right);
      if (targets.length === 0) {
        return [];
      }
      return [targets[hash(`${state.gameId}:${state.round}:${bot.id}:nominate`) % targets.length]!];
    }
    if (bot.role === 'sheriff') {
      const found = this.sheriffFoundMafiaSeat(state);
      return isValid(found) ? [found] : [];
    }
    if (info.revealed && isValid(info.accused) && this.believesSheriff(state, bot)) {
      return [info.accused];
    }
    return [];
  }

  private isMafiaSeat(state: GameState, seat: number): boolean {
    const player = state.players.find((item) => item.seat === seat);
    return player !== undefined && isMafiaRole(player.role);
  }

  /** 80%-я уверенность бота в раскрывшемся шерифе: детерминированно на партию и день. */
  private believesSheriff(state: GameState, bot: GamePlayer): boolean {
    return hash(`${state.gameId}:${state.round}:${bot.id}:believe`) % 100 < 80;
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
        } else if (accused !== null && allowed.includes(accused) && accused !== bot.seat) {
          targetSeat = accused;
        }
      } else if (
        accused !== null &&
        allowed.includes(accused) &&
        accused !== bot.seat &&
        this.believesSheriff(state, bot)
      ) {
        // Мирные и доктор верят раскрывшемуся шерифу с вероятностью 80%.
        targetSeat = accused;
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

  /** Единая цель мафии в голосовании: шериф по подсказке → обвинение шерифа → горожанин. */
  private mafiaVoteTarget(state: GameState, allowed: number[], accused: number | null): number | null {
    const isMafiaSeat = (seat: number) => {
      const player = state.players.find((item) => item.seat === seat);
      return player !== undefined && isMafiaRole(player.role);
    };
    const hint = this.knownSheriffSeat(state);
    if (hint !== null && allowed.includes(hint) && !isMafiaSeat(hint)) {
      return hint;
    }
    if (accused !== null && allowed.includes(accused) && !isMafiaSeat(accused)) {
      return accused;
    }
    const targets = allowed.filter((seat) => !isMafiaSeat(seat));
    if (targets.length === 0) {
      return null;
    }
    return targets[hash(`${state.gameId}:${state.round}:${state.vote?.roundNo}:mafia-vote`) % targets.length]!;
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
    const sheriff = state.players.find((player) => player.role === 'sheriff');
    if (!sheriff) {
      return null;
    }
    const revealed = state.log.some(
      (event) =>
        event.type === 'player_speech' &&
        event.payload.actorId === sheriff.id &&
        (event.payload.kind === 'sheriff_reveal' ||
          event.payload.kind === 'sheriff_found_mafia' ||
          event.payload.kind === 'sheriff_found_civilian'),
    );
    return revealed ? sheriff : null;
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
    const timer = setTimeout(() => {
      this.timers.get(roomId)?.delete(timer);
      try {
        callback();
      } catch {
        // Ошибка бота не должна ронять сервер.
      }
    }, Math.max(0, delay));
    timer.unref();
    const set = this.timers.get(roomId) ?? new Set<Timer>();
    set.add(timer);
    this.timers.set(roomId, set);
    return timer;
  }

  private clearRoom(roomId: string): void {
    const set = this.timers.get(roomId);
    if (!set) {
      return;
    }
    for (const timer of set) {
      clearTimeout(timer);
    }
    this.timers.delete(roomId);
  }
}

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}
