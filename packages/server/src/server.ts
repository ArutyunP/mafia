import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { loadConfig, type GameTimingSettings, type ServerConfig } from './config.js';
import { toErrorPayload } from './errors.js';
import { ActionRepository } from './db/action-repo.js';
import { CardViewRepository } from './db/card-view-repo.js';
import { closeDatabase, openDatabase, type SqliteDatabase } from './db/connection.js';
import { GameRepository } from './db/game-repo.js';
import { PhaseRepository } from './db/phase-repo.js';
import { PlayerRepository } from './db/player-repo.js';
import { RoomRepository } from './db/room-repo.js';
import { StatsRepository } from './db/stats-repo.js';
import { VoteRepository } from './db/vote-repo.js';
import { runTtl } from './db/ttl.js';
import { BotService, type BotServiceOptions } from './game/bot-service.js';
import { CardService } from './game/card-service.js';
import { GameService } from './game/game-service.js';
import { StatsService } from './game/stats-service.js';
import { normalizeCode } from './tokens.js';
import { checkMedia, phraseDurationMs } from './media.js';
import { detectLanAddress } from './network.js';
import { LobbyService } from './rooms/lobby-service.js';
import { registerSocketHandlers, type MafiaIOServer } from './realtime/socket-server.js';

export interface MafiaServerHandle {
  fastify: FastifyInstance;
  io: MafiaIOServer;
  db: SqliteDatabase;
  service: LobbyService;
  gameService: GameService;
  cardService: CardService;
  statsService: StatsService;
  botService: BotService;
  config: ServerConfig;
  port: number;
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
}

export interface CreateServerOptions extends Omit<Partial<ServerConfig>, 'gameTiming'> {
  /** Тайминги можно переопределить частично: остальные берутся из DEFAULT_GAME_TIMING. */
  gameTiming?: Partial<GameTimingSettings>;
  /** Отключить фоновые джобы (TTL, чистка лимитов) — нужно интеграционным тестам. */
  disableBackgroundJobs?: boolean;
  /** Настройки серверного движка ботов (задержки реплик/голосов). */
  botOptions?: BotServiceOptions;
  /**
   * IPv4 для ссылки/QR-кода, когда `BASE_URL` не задан. `null` — отключить
   * автоподбор и отдавать относительную ссылку (удобно тестам).
   */
  lanAddress?: string | null;
}

interface HealthPayload {
  status: 'ok' | 'degraded';
  db: 'ok';
  media: 'ok' | 'missing';
  rooms: number;
}

/**
 * HTTP + Socket.IO на одном сервере (§4.4). HTTP отдаёт только `/health`,
 * редирект `/r/:code` и статику собранного клиента; роли — только по сокету.
 */
export async function createMafiaServer(options: CreateServerOptions = {}): Promise<MafiaServerHandle> {
  const baseConfig = loadConfig();
  const config: ServerConfig = {
    ...baseConfig,
    ...options,
    limits: { ...baseConfig.limits, ...(options.limits ?? {}) },
    gameTiming: { ...baseConfig.gameTiming, ...(options.gameTiming ?? {}) },
  };

  const db = openDatabase(config.dbPath);
  const roomRepo = new RoomRepository(db);
  const playerRepo = new PlayerRepository(db);
  const gameRepo = new GameRepository(db);
  const phaseRepo = new PhaseRepository(db);
  const actionRepo = new ActionRepository(db);
  const voteRepo = new VoteRepository(db);
  const cardViewRepo = new CardViewRepository(db);
  // Ссылка и QR для телефонов: BASE_URL, иначе LAN-IP машины с портом, а не localhost.
  const lanAddress =
    options.lanAddress !== undefined
      ? options.lanAddress
      : config.baseUrl
        ? null
        : detectLanAddress();
  let actualPort = config.port;
  const service = new LobbyService({
    roomRepo,
    playerRepo,
    gameRepo,
    limits: config.limits,
    roomCreateEnabled: config.roomCreateEnabled,
    baseUrl: config.baseUrl,
    joinOrigin: () => {
      if (!lanAddress) {
        return null;
      }
      const portPart = actualPort === 80 ? '' : `:${actualPort}`;
      return `http://${lanAddress}${portPart}`;
    },
  });
  const gameService = new GameService({
    gameRepo,
    phaseRepo,
    actionRepo,
    voteRepo,
    timing: config.gameTiming,
  });
  const cardService = new CardService({
    gameRepo,
    cardViewRepo,
    cardRequestCooldownMs: config.gameTiming.cardRequestCooldownMs,
  });
  const statsService = new StatsService(new StatsRepository(db), roomRepo);
  const botService = new BotService(gameService, {
    // Очередь реплик без наложения (v0.16, Б-42): длительности берём из манифеста.
    speechDurationMs: (phraseIds) =>
      config.mediaDir ? phraseDurationMs(config.mediaDir, phraseIds) : 0,
    ...options.botOptions,
  });
  botService.attach();

  const fastify = Fastify({
    logger: false,
    trustProxy: config.trustProxy,
  });
  fastify.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
  });

  const io: MafiaIOServer = new Server(fastify.server, {
    serveClient: false,
    maxHttpBufferSize: 64 * 1024,
  });
  registerSocketHandlers(
    io,
    service,
    gameService,
    cardService,
    statsService,
    config.trustProxy,
    botService,
  );

  // Незавершённая ночь не должна зависать после рестарта: поднимаем идущие партии,
  // просроченные подфазы закрываются сразу, уже поданные действия сохраняются.
  for (const game of gameRepo.runningGames()) {
    const room = roomRepo.findById(game.room_id);
    if (room) {
      gameService.resume(room.id, room.code);
      botService.kick(room.id);
    }
  }

  fastify.get('/health', async (_request, reply): Promise<HealthPayload> => {
    db.prepare('SELECT 1').get();
    const media = config.mediaDir ? checkMedia(config.mediaDir) : null;
    const payload: HealthPayload = {
      status: media?.status === 'ok' ? 'ok' : 'degraded',
      db: 'ok',
      media: media?.status ?? 'missing',
      rooms: roomRepo.countOpen(),
    };
    // Docker healthcheck считает контейнер здоровым только при 200 (S-10).
    return reply.code(payload.status === 'ok' ? 200 : 503).send(payload);
  });

  fastify.get<{ Params: { code: string } }>('/r/:code', async (request, reply) => {
    const code = normalizeCode(request.params.code);
    return reply.code(302).redirect(`/play?room=${encodeURIComponent(code)}`);
  });

  // Итоги партии доступны по коду комнаты и после рестарта сервера (AC-16).
  fastify.get<{ Params: { code: string } }>('/api/games/:code/summary', async (request, reply) => {
    try {
      return statsService.roomSummary(request.params.code);
    } catch (error) {
      const payload = toErrorPayload(error);
      const status = payload.code === 'E_NOT_FOUND' || payload.code === 'E_BAD_CODE' ? 404 : 400;
      return reply.code(status).send(payload);
    }
  });

  fastify.get<{ Params: { nick: string } }>('/api/nick/:nick/stats', async (request, reply) => {
    try {
      return statsService.nickStats(request.params.nick);
    } catch (error) {
      const payload = toErrorPayload(error);
      const status = payload.code === 'E_NICK_INVALID' ? 400 : 500;
      return reply.code(status).send(payload);
    }
  });

  if (config.staticDir && existsSync(config.staticDir)) {
    await fastify.register(fastifyStatic, {
      root: config.staticDir,
      wildcard: false,
    });
    fastify.setNotFoundHandler((request, reply) => {
      if (request.method !== 'GET' || request.url.startsWith('/api') || request.url.startsWith('/socket.io')) {
        return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'Маршрут не найден' });
      }
      return reply.sendFile('index.html');
    });
  }

  // Медиапакет отдаётся отдельным корнем: файлы версионируются манифестом и
  // кэшируются надолго, пересборка меняет имена/хеши.
  if (config.mediaDir && existsSync(config.mediaDir)) {
    await fastify.register(fastifyStatic, {
      root: config.mediaDir,
      prefix: '/media/',
      decorateReply: false,
      maxAge: '7d',
      setHeaders: (res, path) => {
        if (path.endsWith('manifest.json')) {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
  }

  let ttlTimer: NodeJS.Timeout | null = null;
  if (!options.disableBackgroundJobs && config.ttlIntervalMs !== null) {
    ttlTimer = setInterval(() => {
      try {
        runTtl(db, {
          roomTtlHours: config.roomTtlHours,
          gameTtlDays: config.gameTtlDays,
          nickStatTtlDays: 180,
        });
        service.pruneRateLimits();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'неизвестная ошибка';
        console.error(`TTL-джоб завершился ошибкой: ${message}`);
      }
    }, config.ttlIntervalMs);
    ttlTimer.unref();
  }

  const handle: MafiaServerHandle = {
    fastify,
    io,
    db,
    service,
    gameService,
    cardService,
    statsService,
    botService,
    config,
    get port() {
      return actualPort;
    },
    async listen(port?: number): Promise<number> {
      const target = port ?? config.port;
      await fastify.listen({ port: target, host: '0.0.0.0' });
      const address = fastify.server.address();
      actualPort = typeof address === 'object' && address !== null ? address.port : target;
      return actualPort;
    },
    async close(): Promise<void> {
      if (ttlTimer) {
        clearInterval(ttlTimer);
        ttlTimer = null;
      }
      botService.dispose();
      gameService.dispose();
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      await fastify.close();
      closeDatabase(db);
    },
  };

  return handle;
}
