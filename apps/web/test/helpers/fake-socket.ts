import type {
  Ack,
  AckResult,
  ActionAcceptedPayload,
  CardRequestResult,
  CardRevealResult,
  CardViewMode,
  CardViewsPayload,
  Composition,
  DayTimerPayload,
  ErrorPayload,
  GameStartedPayload,
  HostResumePayload,
  HostVoteBallot,
  JoinedPayload,
  LeavePayload,
  PhaseChangedPayload,
  ResumePlayerPayload,
  RoomCreatedPayload,
  RoomStatePayload,
  ServerToClientEvents,
  Settings,
  VoteCastPayload,
  VoteResultPayload,
} from '../../src/api/protocol';
import type { LobbyRawSocket } from '../../src/lib/socket';

type PayloadOf<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];

const OK_LEAVE: AckResult<LeavePayload> = { ok: true, data: { left: true } };

/** Мок-сокет: позволяет вручную вызывать события и управлять ответами на команды. */
export class FakeRawSocket implements LobbyRawSocket {
  connected = false;
  token: string | null = null;
  connectCalls = 0;
  disconnectCalls = 0;
  respondToCommands = true;
  createCalls = 0;
  newGameCalls = 0;
  joinCalls: Array<{ code: string; nick: string }> = [];
  nextCalls = 0;
  hostVoteCalls: Array<{ roundNo: number; votes: HostVoteBallot[] }> = [];
  voteCastCalls: Array<{ roundNo: number; targetSeat: number | null; abstain: boolean }> = [];
  voteCloseCalls: number[] = [];
  dayTimerStartCalls: Array<{ playerId: string | null }> = [];
  dayTimerStopCalls = 0;
  actionCalls: Array<{ targetSeat: number | null; phaseId: string | null }> = [];
  revealCalls: Array<{ mode: CardViewMode; holdMs: number }> = [];
  requestCalls = 0;
  grantCalls: string[] = [];
  denyCalls: string[] = [];

  createResult: AckResult<RoomCreatedPayload> = {
    ok: true,
    data: { code: 'ABC234', joinUrl: '/r/ABC234', hostToken: 'host-token' },
  };
  joinResult: AckResult<JoinedPayload> = {
    ok: true,
    data: { playerToken: 'player-token', state: emptyState() },
  };
  resumeHostResult: AckResult<HostResumePayload> = { ok: true, data: { state: emptyState() } };
  resumePlayerResult: AckResult<ResumePlayerPayload> = {
    ok: true,
    data: {
      playerToken: 'player-token',
      state: emptyState(),
      role: null,
      game: null,
      card: null,
      eliminated: null,
    },
  };
  nextResult: AckResult<PhaseChangedPayload> = {
    ok: true,
    data: {
      phaseId: 'game:1:night_intro',
      phase: 'night_intro',
      roundNo: 1,
      deadlineAt: null,
      durationMs: 0,
      nextPhase: 'mafia_meet',
    },
  };
  revealResult: AckResult<CardRevealResult> = {
    ok: true,
    data: { mode: 'first', views: 1, limit: 3 },
  };
  actionResult: AckResult<ActionAcceptedPayload> = {
    ok: true,
    data: { phaseId: 'game:1:mafia_shot', targetSeat: 2 },
  };
  requestResult: AckResult<CardRequestResult> = {
    ok: true,
    data: { status: 'pending', retryAfterMs: 0 },
  };
  cardViewsResult: AckResult<CardViewsPayload> = {
    ok: true,
    data: { gameId: 'game', limit: 3, views: [] },
  };

  private connectHandlers = new Set<() => void>();
  private disconnectHandlers = new Set<(reason: string) => void>();
  private connectErrorHandlers = new Set<(message: string) => void>();
  private serverErrorHandlers = new Set<(payload: ErrorPayload) => void>();
  private eventHandlers = new Map<string, Set<(payload: unknown) => void>>();

  setAuth(token: string | null): void {
    this.token = token;
  }

  connect(): void {
    this.connectCalls += 1;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.connected = false;
  }

  onConnect(handler: () => void): void {
    this.connectHandlers.add(handler);
  }

  onDisconnect(handler: (reason: string) => void): void {
    this.disconnectHandlers.add(handler);
  }

  onConnectError(handler: (message: string) => void): void {
    this.connectErrorHandlers.add(handler);
  }

  onServerError(handler: (payload: ErrorPayload) => void): void {
    this.serverErrorHandlers.add(handler);
  }

  onEvent<E extends keyof ServerToClientEvents>(
    event: E,
    handler: (payload: PayloadOf<E>) => void,
  ): void {
    const handlers = this.eventHandlers.get(event) ?? new Set<(payload: unknown) => void>();
    handlers.add(handler as (payload: unknown) => void);
    this.eventHandlers.set(event, handlers);
  }

  offEvent<E extends keyof ServerToClientEvents>(
    event: E,
    handler: (payload: PayloadOf<E>) => void,
  ): void {
    this.eventHandlers.get(event)?.delete(handler as (payload: unknown) => void);
  }

  triggerConnect(): void {
    this.connected = true;
    for (const handler of this.connectHandlers) {
      handler();
    }
  }

  triggerDisconnect(reason = 'transport close'): void {
    this.connected = false;
    for (const handler of this.disconnectHandlers) {
      handler(reason);
    }
  }

  triggerConnectError(message = 'connection refused'): void {
    this.connected = false;
    for (const handler of this.connectErrorHandlers) {
      handler(message);
    }
  }

  triggerServerError(payload: ErrorPayload): void {
    for (const handler of this.serverErrorHandlers) {
      handler(payload);
    }
  }

  triggerEvent<E extends keyof ServerToClientEvents>(event: E, payload: PayloadOf<E>): void {
    const handlers = this.eventHandlers.get(event);
    if (!handlers) {
      return;
    }
    for (const handler of handlers) {
      handler(payload);
    }
  }

  emitHostCreate(ack: Ack<RoomCreatedPayload>): void {
    this.createCalls += 1;
    if (this.respondToCommands) {
      ack(this.createResult);
    }
  }

  emitHostResume(ack: Ack<HostResumePayload>): void {
    if (this.respondToCommands) {
      ack(this.resumeHostResult);
    }
  }

  emitHostKick(_playerId: string, ack: Ack<RoomStatePayload>): void {
    if (this.respondToCommands) {
      ack({ ok: true, data: emptyState() });
    }
  }

  emitHostStart(ack: Ack<GameStartedPayload>): void {
    if (this.respondToCommands) {
      ack({ ok: false, error: { code: 'E_PLAYER_COUNT', message: 'мало игроков' } });
    }
  }

  emitHostNewGame(ack: Ack<RoomStatePayload>): void {
    this.newGameCalls += 1;
    if (this.respondToCommands) {
      ack({ ok: true, data: emptyState() });
    }
  }

  emitHostSetSettings(_patch: Partial<Settings>, ack: Ack<RoomStatePayload>): void {
    if (this.respondToCommands) {
      ack({ ok: true, data: emptyState() });
    }
  }

  emitHostSetComposition(
    _composition: Composition,
    ack: Ack<{ state: RoomStatePayload; warnings: string[] }>,
  ): void {
    if (this.respondToCommands) {
      ack({ ok: true, data: { state: emptyState(), warnings: [] } });
    }
  }

  emitHostReorder(_order: string[], ack: Ack<RoomStatePayload>): void {
    if (this.respondToCommands) {
      ack({ ok: true, data: emptyState() });
    }
  }

  emitHostNext(ack: Ack<PhaseChangedPayload>): void {
    this.nextCalls += 1;
    if (this.respondToCommands) {
      ack(this.nextResult);
    }
  }

  emitHostVoteResult(
    roundNo: number,
    votes: HostVoteBallot[],
    ack: Ack<VoteResultPayload>,
  ): void {
    this.hostVoteCalls.push({ roundNo, votes });
    if (this.respondToCommands) {
      ack({
        ok: true,
        data: {
          roundNo,
          eliminatedSeat: null,
          tallies: [],
          tie: false,
          revote: false,
        },
      });
    }
  }

  emitVoteCast(
    roundNo: number,
    targetSeat: number | null,
    abstain: boolean,
    ack: Ack<VoteCastPayload>,
  ): void {
    this.voteCastCalls.push({ roundNo, targetSeat, abstain });
    if (this.respondToCommands) {
      ack({ ok: true, data: { roundNo, targetSeat, abstain } });
    }
  }

  emitVoteClose(roundNo: number, ack: Ack<VoteResultPayload>): void {
    this.voteCloseCalls.push(roundNo);
    if (this.respondToCommands) {
      ack({
        ok: true,
        data: {
          roundNo,
          eliminatedSeat: null,
          tallies: [],
          tie: false,
          revote: false,
        },
      });
    }
  }

  emitDayTimerStart(playerId: string | null, ack: Ack<DayTimerPayload | null>): void {
    this.dayTimerStartCalls.push({ playerId });
    if (this.respondToCommands) {
      ack({
        ok: true,
        data: { speakerSeat: 1, endsAt: 1_000, paused: false, expired: false, durationSec: 30 },
      });
    }
  }

  emitDayTimerStop(ack: Ack<DayTimerPayload | null>): void {
    this.dayTimerStopCalls += 1;
    if (this.respondToCommands) {
      ack({ ok: true, data: null });
    }
  }

  emitActionSubmit(
    targetSeat: number | null,
    phaseId: string | null,
    ack: Ack<ActionAcceptedPayload>,
  ): void {    this.actionCalls.push({ targetSeat, phaseId });
    if (!this.respondToCommands) {
      return;
    }
    if (this.actionResult.ok) {
      ack({
        ok: true,
        data: { phaseId: phaseId ?? this.actionResult.data.phaseId, targetSeat },
      });
    } else {
      ack(this.actionResult);
    }
  }

  emitHostCardGrant(playerId: string, ack: Ack<CardViewsPayload>): void {
    this.grantCalls.push(playerId);
    if (this.respondToCommands) {
      ack(this.cardViewsResult);
    }
  }

  emitHostCardDeny(playerId: string, ack: Ack<CardViewsPayload>): void {
    this.denyCalls.push(playerId);
    if (this.respondToCommands) {
      ack(this.cardViewsResult);
    }
  }

  emitRoomJoin(code: string, nick: string, ack: Ack<JoinedPayload>): void {
    this.joinCalls.push({ code, nick });
    if (this.respondToCommands) {
      ack(this.joinResult);
    }
  }

  emitPlayerResume(ack: Ack<ResumePlayerPayload>): void {
    if (this.respondToCommands) {
      ack(this.resumePlayerResult);
    }
  }

  emitRoomLeave(ack: Ack<LeavePayload>): void {
    if (this.respondToCommands) {
      ack(OK_LEAVE);
    }
  }

  emitRoomState(ack: Ack<RoomStatePayload>): void {
    if (this.respondToCommands) {
      ack({ ok: true, data: emptyState() });
    }
  }

  emitCardReveal(mode: CardViewMode, holdMs: number, ack: Ack<CardRevealResult>): void {
    this.revealCalls.push({ mode, holdMs });
    if (this.respondToCommands) {
      ack(this.revealResult);
    }
  }

  emitCardRequestRepeat(ack: Ack<CardRequestResult>): void {
    this.requestCalls += 1;
    if (this.respondToCommands) {
      ack(this.requestResult);
    }
  }
}

export function emptyState(): RoomStatePayload {
  return {
    code: 'ABC234',
    status: 'open',
    settings: {
      playMode: 'local',
      votingMode: 'host',
      dayTimerSec: 0,
      revealEliminatedRole: false,
      highlightAction: true,
      vibration: false,
    },
    compositionPreview: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
    compositionWarnings: [],
    players: [],
    me: null,
    game: null,
  };
}
