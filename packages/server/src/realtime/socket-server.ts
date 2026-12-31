import type { SpeechKind } from '@mafia/core';
import type { Server, Socket } from 'socket.io';
import type {
  Ack,
  ClientToServerEvents,
  ErrorPayload,
  GameFinishedPayload,
  HostActionsStatePayload,
  MorningResultPayload,
  PlayerEliminatedPayload,
  RoomStatePayload,
  ServerToClientEvents,
  VoteResultPayload,
} from '../protocol.js';
import { ServerError, toErrorPayload } from '../errors.js';
import type { BotService } from '../game/bot-service.js';
import type { CardService } from '../game/card-service.js';
import type { GameService } from '../game/game-service.js';
import type { StatsService } from '../game/stats-service.js';
import type { LobbyService, ResumePlayerResult } from '../rooms/lobby-service.js';
import type { Session } from '../rooms/session.js';

/** Данные, привязанные к сокету: сессия, токен из handshake и IP для лимитов. */
export interface SocketData {
  session: Session | null;
  token: string | null;
  ip: string;
}

interface InterServerEvents {
  ping: () => void;
}

export type MafiaIOServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export type MafiaSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

function readHandshakeToken(socket: MafiaSocket): string | null {
  const auth: unknown = socket.handshake.auth;
  if (typeof auth !== 'object' || auth === null) {
    return null;
  }
  const token = (auth as Record<string, unknown>).token;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

function readHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

function resolveIp(socket: MafiaSocket, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = readHeader(socket.handshake.headers['x-forwarded-for']);
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim();
      if (first) {
        return first;
      }
    }
  }
  return socket.handshake.address;
}

function playerRoom(playerId: string): string {
  return `player:${playerId}`;
}

function requireHost(socket: MafiaSocket): Extract<Session, { kind: 'host' }> {
  const session = socket.data.session;
  if (!session || session.kind !== 'host') {
    throw new ServerError('E_FORBIDDEN', 'Действие доступно только ведущему');
  }
  return session;
}

function requirePlayer(socket: MafiaSocket): Extract<Session, { kind: 'player' }> {
  const session = socket.data.session;
  if (!session || session.kind !== 'player') {
    throw new ServerError('E_FORBIDDEN', 'Действие доступно только игроку комнаты');
  }
  return session;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function run<T>(
  socket: MafiaSocket,
  ack: Ack<T> | undefined,
  action: () => T | Promise<T>,
): Promise<void> {
  try {
    const data = await action();
    if (typeof ack === 'function') {
      ack({ ok: true, data });
    }
  } catch (error) {
    const payload = toErrorPayload(error);
    if (typeof ack === 'function') {
      ack({ ok: false, error: payload });
    }
    socket.emit('error', payload);
  }
}

/**
 * Обработчики §4.4.1 для шагов 2–3: лобби, начало ночи, карта и знакомство мафии.
 * Ночные действия, голосование и статистика здесь намеренно отсутствуют.
 */
export function registerSocketHandlers(
  io: MafiaIOServer,
  service: LobbyService,
  gameService: GameService,
  cardService: CardService,
  statsService: StatsService,
  trustProxy: boolean,
  botService: BotService | null = null,
): void {
  /** Прогресс подфазы с советами ботов ведущему в `votingMode='host'` (v0.17, Б-46). */
  const withRecommendations = (
    roomId: string,
    payload: HostActionsStatePayload,
  ): HostActionsStatePayload => {
    const items = botService?.recommendationsFor(roomId) ?? [];
    return items.length > 0 ? { ...payload, recommendations: items } : payload;
  };

  io.use((socket, next) => {
    socket.data.token = readHandshakeToken(socket);
    socket.data.ip = resolveIp(socket, trustProxy);
    socket.data.session = null;
    next();
  });

  const broadcastState = async (code: string): Promise<void> => {
    const sockets = await io.in(code).fetchSockets();
    for (const target of sockets) {
      const session = target.data.session;
      if (!session) {
        continue;
      }
      try {
        target.emit('room:state', service.stateFor(session));
      } catch {
        // Комната могла быть закрыта TTL-джобом — молча пропускаем сокет.
      }
    }
  };

  const emitToHosts = async (
    code: string,
    emit: (target: MafiaSocket) => void,
  ): Promise<void> => {
    const sockets = await io.in(code).fetchSockets();
    for (const remote of sockets) {
      const target = io.sockets.sockets.get(remote.id);
      if (target && target.data.session?.kind === 'host') {
        emit(target);
      }
    }
  };

  /** Адресная рассылка игрокам: прогресс `app`-голосования ведущему не дублируется (§4.1.7, П-7). */
  const emitToPlayers = async (
    code: string,
    emit: (target: MafiaSocket) => void,
  ): Promise<void> => {
    const sockets = await io.in(code).fetchSockets();
    for (const remote of sockets) {
      const target = io.sockets.sockets.get(remote.id);
      if (target && target.data.session?.kind === 'player') {
        emit(target);
      }
    }
  };

  const attachHost = (socket: MafiaSocket, token: string): RoomStatePayload => {
    const resumed = service.resumeHost(token);
    socket.data.session = { kind: 'host', roomId: resumed.room.id, code: resumed.room.code };
    socket.join(resumed.room.code);
    socket.emit('room:state', resumed.state);
    const phase = gameService.resume(resumed.room.id, resumed.room.code);
    if (phase) {
      socket.emit('phase:changed', phase);
      const actions = gameService.hostActions(resumed.room.id);
      if (actions) {
        socket.emit('host:actions_state', withRecommendations(resumed.room.id, actions));
      }
      const nightResult = gameService.nightResultFor(resumed.room.id);
      if (nightResult) {
        socket.emit('host:night_result', nightResult);
      }
      const morning = gameService.morningResultFor(resumed.room.id);
      if (morning) {
        socket.emit('morning:result', morning);
      }
      const voteState = gameService.voteStateFor(resumed.room.id, true);
      if (voteState) {
        socket.emit('vote:state', voteState);
      }
      const voteResult = gameService.voteResultFor(resumed.room.id);
      if (voteResult) {
        socket.emit('vote:result', voteResult);
      }
      const voteSpeech = gameService.voteSpeechFor(resumed.room.id);
      if (voteSpeech) {
        socket.emit('vote:speech', voteSpeech);
      }
      const nominations = gameService.nominationsFor(resumed.room.id, null);
      if (nominations) {
        socket.emit('day:nominations', nominations);
      }
      const defense = gameService.defenseFor(resumed.room.id);
      if (defense) {
        socket.emit('day:defense', defense);
      }
      const lastWord = gameService.lastWordFor(resumed.room.id);
      if (lastWord) {
        socket.emit('last_word', lastWord);
      }
      for (const speech of gameService.speechesFor(resumed.room.id)) {
        socket.emit('speech', speech);
      }
      const dayTimer = gameService.dayTimerFor(resumed.room.id);
      if (dayTimer) {
        socket.emit('day:timer', dayTimer);
      }
      const greeting = gameService.greetingTurnFor(resumed.room.id);
      if (greeting) {
        socket.emit('greeting:turn', greeting);
      }
      const dayTurn = gameService.dayTurnFor(resumed.room.id);
      if (dayTurn) {
        socket.emit('day:turn', dayTurn);
      }
      const views = cardService.viewsForHost(resumed.room.id);
      if (views) {
        socket.emit('host:card_views', views);
      }
    }
    const final = gameService.finalPayloadFor(resumed.room.id);
    if (final) {
      socket.emit('game:finished', final);
    }
    return resumed.state;
  };

  const attachPlayer = (socket: MafiaSocket, token: string): ResumePlayerResult => {
    const resumed = service.resumePlayer(token);
    const session: Session = {
      kind: 'player',
      roomId: resumed.room.id,
      code: resumed.room.code,
      playerId: resumed.player.id,
    };
    socket.data.session = session;
    socket.join(resumed.room.code);
    socket.join(playerRoom(resumed.player.id));
    const firstConnection = service.registerSocket(resumed.player.id, socket.id);
    if (firstConnection) {
      io.to(resumed.room.code).emit('player:connection', {
        playerId: resumed.player.id,
        seat: resumed.player.seat,
        connected: true,
      });
    }
    socket.emit('room:state', resumed.state);
    if (resumed.role) {
      socket.emit('role:assigned', resumed.role);
    }
    const team = gameService.mafiaTeamFor(resumed.room.id, resumed.player.id);
    if (team) {
      socket.emit('mafia:team', team);
    }
    const options = gameService.actionOptionsFor(resumed.room.id, resumed.player.id);
    if (options) {
      socket.emit('action:options', options);
    }
    const check = gameService.checkStateFor(resumed.room.id, resumed.player.id);
    if (check) {
      socket.emit('check:result', check);
    }
    const morning = gameService.morningResultFor(resumed.room.id);
    if (morning) {
      socket.emit('morning:result', morning);
    }
    const voteState = gameService.voteStateFor(resumed.room.id, false, resumed.player.id);
    if (voteState) {
      socket.emit('vote:state', voteState);
    }
    const voteResult = gameService.voteResultFor(resumed.room.id);
    if (voteResult) {
      socket.emit('vote:result', voteResult);
    }
    const voteSpeech = gameService.voteSpeechFor(resumed.room.id);
    if (voteSpeech) {
      socket.emit('vote:speech', voteSpeech);
    }
    const nominations = gameService.nominationsFor(resumed.room.id, resumed.player.id);
    if (nominations) {
      socket.emit('day:nominations', nominations);
    }
    const defense = gameService.defenseFor(resumed.room.id);
    if (defense) {
      socket.emit('day:defense', defense);
    }
    const lastWord = gameService.lastWordFor(resumed.room.id);
    if (lastWord) {
      socket.emit('last_word', lastWord);
    }
    for (const speech of gameService.speechesFor(resumed.room.id)) {
      socket.emit('speech', speech);
    }
    if (resumed.game?.phase === 'mafia_shot') {
      const hint = gameService.mafiaHint(resumed.room.id);
      const isMafia = resumed.role?.role === 'mafia' || resumed.role?.role === 'don';
      if (hint && isMafia) {
        socket.emit('mafia:hint', hint);
      }
    }
    if (resumed.game?.phase === 'day') {
      const dayTimer = gameService.dayTimerFor(resumed.room.id);
      socket.emit('day:speaker', { speakerSeat: dayTimer?.speakerSeat ?? null });
    }
    const greeting = gameService.greetingTurnFor(resumed.room.id);
    if (greeting) {
      socket.emit('greeting:turn', greeting);
    }
    const dayTurn = gameService.dayTurnFor(resumed.room.id);
    if (dayTurn) {
      socket.emit('day:turn', dayTurn);
    }
    const final = gameService.finalPayloadFor(resumed.room.id);
    if (final) {
      socket.emit('game:finished', final);
    }
    return resumed;
  };

  // Смена фазы: широковещательный `phase:changed`, адресные опции действия,
  // прогресс и итог ночи — только ведущему, публичные итоги — всем.
  gameService.onPhase(({ roomId, code, announce, payload, mafiaTeam, publicEvents, actionOptions, hostActions, nightResult, voteState, voteSpeech, nominations, defense, lastWord, dayTimer, greeting, dayTurn }) => {
    if (announce) {
      io.to(code).emit('phase:changed', payload);
    }
    // Ход знакомства/дня рассылаем только когда он действительно сменился
    // (событие greeting_turn/day_turn) либо при входе в фазу: иначе каждое
    // действие в фазе повторно запускало озвучку на устройствах.
    const greetingChanged =
      announce || publicEvents.some((event) => event.type === 'greeting_turn');
    const dayTurnChanged =
      announce || publicEvents.some((event) => event.type === 'day_turn');
    if (greeting && greetingChanged) {
      io.to(code).emit('greeting:turn', greeting);
    }
    if (dayTurn && dayTurnChanged) {
      io.to(code).emit('day:turn', dayTurn);
    }
    if (mafiaTeam) {
      for (const [playerId, team] of mafiaTeam) {
        io.to(playerRoom(playerId)).emit('mafia:team', team);
      }
    }
    for (const [playerId, options] of actionOptions) {
      io.to(playerRoom(playerId)).emit('action:options', options);
    }
    if (hostActions) {
      // Слушатели фаз (боты) могли успеть сделать ход до этой рассылки —
      // отдаём актуальный снимок, а не устаревший из события.
      const fresh = gameService.hostActions(roomId) ?? hostActions;
      const payload = withRecommendations(roomId, fresh);
      void emitToHosts(code, (target) => target.emit('host:actions_state', payload));
    }
    if (nightResult) {
      void emitToHosts(code, (target) => target.emit('host:night_result', nightResult));
    }
    if (voteState) {
      void emitToHosts(code, (target) => target.emit('vote:state', voteState.host));
      if (voteState.players) {
        // Каждому игроку — свой `youVoted`: по нему экран P-9 показывает
        // «голос принят» даже если ответ на `vote:cast` потерялся.
        void emitToPlayers(code, (target) => {
          const session = target.data.session;
          if (!session || session.kind !== 'player') {
            return;
          }
          const payload = gameService.voteStateFor(session.roomId, false, session.playerId);
          if (payload) {
            target.emit('vote:state', payload);
          }
        });
      }
    }
    if (voteSpeech) {
      io.to(code).emit('vote:speech', voteSpeech);
    }
    if (nominations) {
      // Выставления дня: ведущему — список, каждому игроку — ещё и его выбор.
      void emitToHosts(code, (target) => target.emit('day:nominations', nominations));
      void emitToPlayers(code, (target) => {
        const session = target.data.session;
        if (!session || session.kind !== 'player') {
          return;
        }
        const own = gameService.nominationsFor(session.roomId, session.playerId);
        if (own) {
          target.emit('day:nominations', own);
        }
      });
    }
    if (defense) {
      io.to(code).emit('day:defense', defense);
    }
    if (lastWord) {
      io.to(code).emit('last_word', lastWord);
    }
    if (payload.phase === 'mafia_shot') {
      // Б-12: подсказка дона — только живой мафии-человеку, адресно.
      const hint = gameService.mafiaHint(roomId);
      const context = gameService.botContext(roomId);
      if (hint && context) {
        for (const player of context.state.players) {
          if (player.alive && !player.isBot && (player.role === 'mafia' || player.role === 'don')) {
            io.to(playerRoom(player.id)).emit('mafia:hint', hint);
          }
        }
      }
    }
    if (payload.phase === 'day') {
      const timer = dayTimer ?? {
        speakerSeat: null,
        endsAt: null,
        paused: false,
        expired: false,
        durationSec: 0,
      };
      void emitToHosts(code, (target) => target.emit('day:timer', timer));
      const speakerSeat = dayTimer?.speakerSeat ?? null;
      void emitToPlayers(code, (target) => target.emit('day:speaker', { speakerSeat }));
    }
    for (const event of publicEvents) {
      switch (event.type) {        case 'player_eliminated':
          io.to(code).emit(
            'player:eliminated',
            event.payload as unknown as PlayerEliminatedPayload,
          );
          break;
        case 'morning_result':
          io.to(code).emit('morning:result', event.payload as unknown as MorningResultPayload);
          break;
        case 'vote_result':
          io.to(code).emit('vote:result', event.payload as unknown as VoteResultPayload);
          break;
        case 'player_speech':
          io.to(code).emit('speech', {
            seat: typeof event.payload.seat === 'number' ? event.payload.seat : 0,
            nick: typeof event.payload.nick === 'string' ? event.payload.nick : '',
            kind: event.payload.kind as SpeechKind,
            targetSeat:
              typeof event.payload.targetSeat === 'number' ? event.payload.targetSeat : null,
            text: typeof event.payload.text === 'string' ? event.payload.text : '',
            phraseIds: Array.isArray(event.payload.phraseIds)
              ? (event.payload.phraseIds as string[])
              : [],
            at: typeof event.payload.at === 'number' ? event.payload.at : 0,
          });
          break;
        case 'game_finished':
          io.to(code).emit('game:finished', event.payload as unknown as GameFinishedPayload);
          break;
        case 'game_aborted': {
          io.to(code).emit('game:aborted', { reason: 'host_aborted' });
          // К-33: для живых клиентов показываем тот же финальный экран, что и при реконнекте.
          const aborted = gameService.finalPayloadFor(roomId);
          if (aborted) {
            io.to(code).emit('game:finished', aborted);
          }
          break;
        }
        default:
          break;
      }
    }
    void broadcastState(code);
  });

  // Прогресс ночной подфазы и адресные ответы на действие игрока.
  gameService.onNightAction(({ roomId, code, hostActions, accepted, check }) => {
    const payload = withRecommendations(roomId, hostActions);
    void emitToHosts(code, (target) => target.emit('host:actions_state', payload));
    if (accepted) {
      io.to(playerRoom(accepted.playerId)).emit('action:accepted', accepted.payload);
    }
    if (check) {
      io.to(playerRoom(check.playerId)).emit('check:result', check.payload);
    }
  });

  // Просмотры и разрешения карты: запросы и счётчики — только ведущему.
  cardService.onEvent((event) => {
    switch (event.type) {
      case 'request':
        void emitToHosts(event.code, (target) => target.emit('card:request', event.request));
        break;
      case 'views':
        void emitToHosts(event.code, (target) => target.emit('host:card_views', event.views));
        break;
      case 'granted':
        io.to(playerRoom(event.playerId)).emit('role:repeat', {
          role: event.role,
          roleName: event.roleName,
          grantedBy: 'host',
        });
        break;
      case 'denied':
        io.to(playerRoom(event.playerId)).emit('card:denied', { reason: 'host_denied' });
        break;
    }
  });

  io.on('connection', (socket) => {
    const token = socket.data.token;

    socket.on('host:create', (ack) => {
      void run(socket, ack, () => {
        const created = service.createRoom(socket.data.ip);
        socket.data.session = {
          kind: 'host',
          roomId: created.room.id,
          code: created.room.code,
        };
        socket.join(created.room.code);
        const payload = {
          code: created.room.code,
          joinUrl: service.joinUrl(created.room.code),
          hostToken: created.hostToken,
        };
        socket.emit('room:created', payload);
        socket.emit('room:state', created.state);
        return payload;
      });
    });

    socket.on('host:resume', (ack) => {
      void run(socket, ack, () => {
        const token = socket.data.token;
        if (!token) {
          throw new ServerError('E_FORBIDDEN', 'Нет токена ведущего в handshake');
        }
        const state = attachHost(socket, token);
        return { state, joinUrl: service.joinUrl(state.code) };
      });
    });

    socket.on('player:resume', (ack) => {
      void run(socket, ack, () => {
        const token = socket.data.token;
        if (!token) {
          throw new ServerError('E_FORBIDDEN', 'Нет токена игрока в handshake');
        }
        const resumed = attachPlayer(socket, token);
        return {
          playerToken: token,
          state: resumed.state,
          role: resumed.role,
          game: resumed.game,
          card: cardService.stateFor(resumed.room.id, resumed.player.id),
          eliminated: resumed.eliminated,
        };
      });
    });

    socket.on('room:join', (payload, ack) => {
      void run(socket, ack, async () => {
        if (!isRecord(payload)) {
          throw new ServerError('E_BAD_CODE', 'Некорректный запрос входа');
        }
        const code = typeof payload.code === 'string' ? payload.code : '';
        const nick = typeof payload.nick === 'string' ? payload.nick : '';
        const joined = service.join({ code, nick, ip: socket.data.ip, socketId: socket.id });
        const session: Session = {
          kind: 'player',
          roomId: joined.room.id,
          code: joined.room.code,
          playerId: joined.player.id,
        };
        socket.data.session = session;
        socket.join(joined.room.code);
        socket.join(playerRoom(joined.player.id));
        const firstConnection = service.registerSocket(joined.player.id, socket.id);
        socket.to(joined.room.code).emit('player:joined', {
          player: {
            id: joined.player.id,
            nick: joined.player.nick,
            seat: joined.player.seat,
            connected: true,
            isBot: false,
          },
        });
        if (firstConnection) {
          io.to(joined.room.code).emit('player:connection', {
            playerId: joined.player.id,
            seat: joined.player.seat,
            connected: true,
          });
        }
        await broadcastState(joined.room.code);
        return { playerToken: joined.playerToken, state: service.stateFor(session) };
      });
    });

    socket.on('room:leave', (ack) => {
      void run(socket, ack, async () => {
        const session = requirePlayer(socket);
        const player = service.leave(session.roomId, session.playerId);
        service.unregisterSocket(player.id, socket.id);
        socket.leave(session.code);
        socket.leave(playerRoom(player.id));
        socket.data.session = null;
        io.to(session.code).emit('player:left', {
          playerId: player.id,
          seat: player.seat,
          nick: player.nick,
        });
        await broadcastState(session.code);
        return { left: true as const };
      });
    });

    socket.on('room:state', (ack) => {
      void run(socket, ack, () => {
        const session = socket.data.session;
        if (!session) {
          throw new ServerError('E_FORBIDDEN', 'Сначала войдите в комнату');
        }
        return service.stateFor(session);
      });
    });

    socket.on('host:kick', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || typeof payload.playerId !== 'string') {
          throw new ServerError('E_NOT_FOUND', 'Не указан игрок');
        }
        const player = service.kick(session.roomId, payload.playerId);
        io.to(session.code).emit('player:left', {
          playerId: player.id,
          seat: player.seat,
          nick: player.nick,
        });
        for (const socketId of service.socketsOf(player.id)) {
          const target = io.sockets.sockets.get(socketId);
          if (!target) {
            continue;
          }
          const notice: ErrorPayload = {
            code: 'E_FORBIDDEN',
            message: 'Ведущий удалил вас из комнаты',
          };
          target.emit('error', notice);
          target.leave(session.code);
          target.leave(playerRoom(player.id));
          service.unregisterSocket(player.id, socketId);
          target.data.session = null;
          target.disconnect(true);
        }
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:rooms', (payload, ack) => {
      void run(socket, ack, () => {
        const tokens =
          isRecord(payload) && Array.isArray(payload.tokens)
            ? payload.tokens.filter((item): item is string => typeof item === 'string')
            : [];
        return { rooms: service.roomsByTokens(tokens) };
      });
    });

    socket.on('host:add_bot', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        const nick =
          isRecord(payload) && typeof payload.nick === 'string' ? payload.nick : undefined;
        const profile =
          isRecord(payload) && typeof payload.profile === 'string' ? payload.profile : undefined;
        const player = service.addBot(session.roomId, nick, profile);
        io.to(session.code).emit('player:joined', {
          player: {
            id: player.id,
            nick: player.nick,
            seat: player.seat,
            connected: true,
            isBot: true,
            botProfile: player.bot_profile,
          },
        });
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:set_bot_profile', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || typeof payload.playerId !== 'string') {
          throw new ServerError('E_SETTINGS_INVALID', 'Ожидается playerId и profile');
        }
        service.setBotProfile(session.roomId, payload.playerId, payload.profile);
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:abort', (ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        gameService.abort(session.roomId, session.code);
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:set_settings', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || !isRecord(payload.patch)) {
          throw new ServerError('E_SETTINGS_INVALID', 'Ожидается объект patch');
        }
        service.setSettings(session.roomId, payload.patch);
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:set_composition', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        if (!isRecord(payload)) {
          throw new ServerError('E_COMPOSITION_INVALID', 'Ожидается объект состава');
        }
        const mafia = payload.mafia;
        const don = payload.don;
        const sheriff = payload.sheriff;
        const doctor = payload.doctor;
        const civilian = payload.civilian;
        if (
          typeof mafia !== 'number' ||
          typeof don !== 'number' ||
          typeof sheriff !== 'number' ||
          typeof doctor !== 'number' ||
          typeof civilian !== 'number'
        ) {
          throw new ServerError('E_COMPOSITION_INVALID', 'Все количества ролей должны быть числами');
        }
        const warnings = service.setComposition(session.roomId, {
          mafia,
          don,
          sheriff,
          doctor,
          civilian,
        });
        await broadcastState(session.code);
        return { state: service.stateFor(session), warnings };
      });
    });

    socket.on('host:reorder', (payload, ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || !Array.isArray(payload.order)) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается массив order');
        }
        const order = payload.order.filter((id): id is string => typeof id === 'string');
        if (order.length !== payload.order.length) {
          throw new ServerError('E_STATE_INVALID', 'Порядок должен состоять из идентификаторов');
        }
        service.reorder(session.roomId, order);
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:start', (ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        const result = service.start(session.roomId);
        gameService.start(session.roomId, session.code, result.state);
        for (const [playerId, assignment] of result.assignments) {
          io.to(playerRoom(playerId)).emit('role:assigned', assignment);
        }
        io.to(session.code).emit('game:started', result.started);
        const phase = gameService.currentPhase(session.roomId);
        if (phase) {
          io.to(session.code).emit('phase:changed', phase);
        }
        await broadcastState(session.code);
        const views = cardService.viewsForHost(session.roomId);
        if (views) {
          socket.emit('host:card_views', views);
        }
        return result.started;
      });
    });

    socket.on('host:new_game', (ack) => {
      void run(socket, ack, async () => {
        const session = requireHost(socket);
        service.newGame(session.roomId);
        io.to(session.code).emit('game:new');
        await broadcastState(session.code);
        return service.stateFor(session);
      });
    });

    socket.on('host:next', (ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        return gameService.next(session.roomId, session.code);
      });
    });

    // Этап 1.3 (Д-2): «Передать ход другому игроку» / «Общее обсуждение».
    socket.on('host:greeting_next', (ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        return gameService.greetingNext(session.roomId, session.code);
      });
    });

    // Этап 1.3 (Д-6, Д-7): «Следующий» в дне; после последнего — оправдания.
    socket.on('host:day_next', (ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        return gameService.dayNext(session.roomId, session.code);
      });
    });

    // Этап 1.3.1: игрок сам завершает свой дневной ход.
    socket.on('day:pass', (ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        return gameService.dayPass(session.roomId, session.code, session.playerId);
      });
    });

    // Этап 1.3 (Д-8, Д-9): фраза чата комнаты в свою речь.
    socket.on('speech:phrase', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        if (!isRecord(payload) || typeof payload.phraseId !== 'string') {
          throw new ServerError('E_TARGET_INVALID', 'Ожидается phraseId и targetSeat');
        }
        const targetSeat = payload.targetSeat;
        if (
          targetSeat !== null &&
          targetSeat !== undefined &&
          (typeof targetSeat !== 'number' || !Number.isInteger(targetSeat) || targetSeat < 1)
        ) {
          throw new ServerError('E_TARGET_INVALID', 'Цель — номер живого игрока');
        }
        return gameService.speakPhrase(
          session.roomId,
          session.code,
          session.playerId,
          payload.phraseId,
          targetSeat === undefined ? null : targetSeat,
        );
      });
    });

    // Этап 1.3 (Д-10): игрок сам запрашивает свои опции ночного действия,
    // если push-событие потерялось — интерфейс обновляется без перезагрузки.
    socket.on('action:state', (ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        return gameService.actionOptionsFor(session.roomId, session.playerId);
      });
    });

    // Действие за игрока по решению ведущего (v0.17, Б-48).
    socket.on('host:override_action', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (
          !isRecord(payload) ||
          typeof payload.phaseId !== 'string' ||
          typeof payload.playerId !== 'string' ||
          (payload.targetSeat !== null &&
            (typeof payload.targetSeat !== 'number' ||
              !Number.isInteger(payload.targetSeat) ||
              payload.targetSeat < 1))
        ) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается phaseId, playerId и targetSeat');
        }
        gameService.hostOverrideAction(
          session.roomId,
          session.code,
          payload.phaseId,
          payload.playerId,
          payload.targetSeat,
        );
        const updated = gameService.hostActions(session.roomId);
        if (!updated) {
          throw new ServerError('E_STATE_INVALID', 'Подфаза не собирает действий');
        }
        return withRecommendations(session.roomId, updated);
      });
    });

    socket.on('day:timer:start', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || (payload.playerId !== null && typeof payload.playerId !== 'string')) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается игрок или null');
        }
        return gameService.startDayTimer(session.roomId, session.code, payload.playerId);
      });
    });

    socket.on('day:timer:stop', (ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        return gameService.stopDayTimer(session.roomId, session.code);
      });
    });

    socket.on('host:vote_result', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (
          !isRecord(payload) ||
          typeof payload.roundNo !== 'number' ||
          !Number.isInteger(payload.roundNo) ||
          !Array.isArray(payload.votes)
        ) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается тур и список голосов');
        }
        const ballots = payload.votes.map((item) => {
          if (!isRecord(item) || typeof item.voterSeat !== 'number' || !Number.isInteger(item.voterSeat)) {
            throw new ServerError('E_STATE_INVALID', 'Голос должен содержать номер голосующего');
          }
          const targetSeat = item.targetSeat;
          if (
            targetSeat !== null &&
            (typeof targetSeat !== 'number' || !Number.isInteger(targetSeat) || targetSeat < 1)
          ) {
            throw new ServerError('E_STATE_INVALID', 'Цель голоса — номер места или воздержание');
          }
          return { voterSeat: item.voterSeat, targetSeat };
        });
        return gameService.submitHostVoteResult(
          session.roomId,
          session.code,
          payload.roundNo,
          ballots,
        );
      });
    });

    socket.on('vote:cast', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        if (!isRecord(payload) || typeof payload.roundNo !== 'number' || !Number.isInteger(payload.roundNo)) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается номер тура голосования');
        }
        const targetSeat = payload.targetSeat;
        if (
          targetSeat !== null &&
          (typeof targetSeat !== 'number' || !Number.isInteger(targetSeat) || targetSeat < 1)
        ) {
          throw new ServerError('E_TARGET_INVALID', 'Цель — номер живого места или воздержание');
        }
        const abstain = payload.abstain === true || targetSeat === null;
        return gameService.castVote(
          session.roomId,
          session.code,
          session.playerId,
          payload.roundNo,
          abstain ? null : targetSeat,
          abstain,
        );
      });
    });

    socket.on('day:nominate', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        if (!isRecord(payload) || !Array.isArray(payload.targetSeats)) {
          throw new ServerError('E_TARGET_INVALID', 'Ожидается список номеров кандидатов');
        }
        const targetSeats: number[] = [];
        for (const item of payload.targetSeats) {
          if (typeof item !== 'number' || !Number.isInteger(item) || item < 1) {
            throw new ServerError('E_TARGET_INVALID', 'Кандидат — номер живого места');
          }
          targetSeats.push(item);
        }
        return gameService.nominate(session.roomId, session.code, session.playerId, targetSeats);
      });
    });

    socket.on('vote:close', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || typeof payload.roundNo !== 'number' || !Number.isInteger(payload.roundNo)) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается номер тура голосования');
        }
        return gameService.closeVote(session.roomId, session.code, payload.roundNo);
      });
    });

    socket.on('action:submit', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        if (!isRecord(payload)) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается выбранная цель');
        }
        const targetSeat = payload.targetSeat;
        if (
          targetSeat !== null &&
          (typeof targetSeat !== 'number' || !Number.isInteger(targetSeat) || targetSeat < 1)
        ) {
          throw new ServerError('E_TARGET_INVALID', 'Цель — номер живого игрока');
        }
        const phaseId = typeof payload.phaseId === 'string' ? payload.phaseId : null;
        return gameService.submitNightAction(
          session.roomId,
          session.code,
          session.playerId,
          phaseId,
          targetSeat,
        );
      });
    });

    socket.on('host:card_grant', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || typeof payload.playerId !== 'string') {
          throw new ServerError('E_NOT_FOUND', 'Не указан игрок');
        }
        return cardService.grant(session.roomId, session.code, payload.playerId);
      });
    });

    socket.on('host:card_deny', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requireHost(socket);
        if (!isRecord(payload) || typeof payload.playerId !== 'string') {
          throw new ServerError('E_NOT_FOUND', 'Не указан игрок');
        }
        return cardService.deny(session.roomId, session.code, payload.playerId);
      });
    });

    socket.on('card:reveal', (payload, ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        if (
          !isRecord(payload) ||
          (payload.mode !== 'first' && payload.mode !== 'repeat') ||
          typeof payload.holdMs !== 'number'
        ) {
          throw new ServerError('E_STATE_INVALID', 'Ожидается режим карты и время удержания');
        }
        return cardService.reveal(
          session.roomId,
          session.code,
          session.playerId,
          payload.holdMs,
        );
      });
    });

    socket.on('card:request_repeat', (ack) => {
      void run(socket, ack, () => {
        const session = requirePlayer(socket);
        return cardService.requestRepeat(session.roomId, session.code, session.playerId);
      });
    });

    // Статистика доступна любому подключённому: роли здесь уже раскрыты, ПДн нет.
    socket.on('stats:game', (payload, ack) => {
      void run(socket, ack, () => {
        if (!isRecord(payload) || typeof payload.code !== 'string') {
          throw new ServerError('E_STATE_INVALID', 'Ожидается код комнаты');
        }
        return statsService.roomSummary(payload.code);
      });
    });

    socket.on('stats:nick', (payload, ack) => {
      void run(socket, ack, () => {
        if (!isRecord(payload) || typeof payload.nick !== 'string') {
          throw new ServerError('E_NICK_INVALID', 'Ожидается ник');
        }
        return statsService.nickStats(payload.nick);
      });
    });

    socket.on('disconnect', () => {
      const session = socket.data.session;
      if (!session || session.kind !== 'player') {
        return;
      }
      const becameDisconnected = service.unregisterSocket(session.playerId, socket.id);
      if (!becameDisconnected) {
        return;
      }
      const player = service.findActivePlayer(session.roomId, session.playerId);
      if (!player) {
        return;
      }
      io.to(session.code).emit('player:connection', {
        playerId: player.id,
        seat: player.seat,
        connected: false,
      });
    });

    // Токен в handshake означает реконнект: возвращаем комнату, роль и фазу адресно.
    if (token) {
      try {
        attachHost(socket, token);
      } catch {
        try {
          attachPlayer(socket, token);
        } catch {
          socket.emit('error', { code: 'E_FORBIDDEN', message: 'Токен недействителен' });
        }
      }
    }
  });
}
