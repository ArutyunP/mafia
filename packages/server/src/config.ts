import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Лимиты шага 2; значения по умолчанию — из §4.7 (S-2) и §4.4.1. */
export interface LimitSettings {
  /** Созданий комнаты на IP в минуту. */
  roomCreatePerMinute: number;
  /** Одновременных активных комнат на IP. */
  roomsPerIp: number;
  /** Попыток входа в комнату на IP в минуту. */
  joinPerIpPerMinute: number;
  /** Попыток входа на сокет в минуту. */
  joinPerSocketPerMinute: number;
  /** Число ошибок входа до блокировки IP. */
  joinErrorsBeforeBlock: number;
  /** Длительность блокировки IP после серии ошибок. */
  joinBlockMs: number;
}

export const DEFAULT_LIMITS: LimitSettings = {
  roomCreatePerMinute: 5,
  roomsPerIp: 10,
  joinPerIpPerMinute: 10,
  joinPerSocketPerMinute: 3,
  joinErrorsBeforeBlock: 20,
  joinBlockMs: 10 * 60 * 1000,
};

/** Тайминги фаз; в тестах уменьшаются через опции сервера. */
export interface GameTimingSettings {
  /** Минимальная доля подфазы до ручного перехода ведущего. */
  nightRoleMinFraction?: number;
  /** Этап 1.3 (Д-1): время представления одного игрока в знакомстве, мс. */
  greetingMs?: number;
  /** `night_intro` до автоматического перехода в `mafia_meet`. */
  nightIntroMs: number;
  /** Окно знакомства мафии: экран «свои» скрывается по дедлайну. */
  mafiaMeetMs: number;
  /** Подфаза выстрела мафии (§4.1.3). */
  mafiaShotMs: number;
  /** Проверка дона (§4.1.3). */
  donCheckMs: number;
  /** Проверка шерифа (§4.1.3). */
  sheriffCheckMs: number;
  /** Лечение доктора (§4.1.3). */
  doctorHealMs: number;
  /** Подфаза разрешения ночи (§4.1.3). */
  nightResolveMs: number;
  /** Голосование с телефонов: автозакрытие тура (§4.1.7). */
  voteMs: number;
  /** Оправдательная речь одного выставленного кандидата в дне. */
  defenseMs: number;
  /** Оправдательная речь одного кандидата при равенстве голосов. */
  voteSpeechMs: number;
  /** Последнее слово изгнанного голосованием (§4.11.4). */
  lastWordMs: number;
  /** Минимальный интервал между запросами карты от одного игрока. */
  cardRequestCooldownMs: number;
}

export const DEFAULT_GAME_TIMING: GameTimingSettings = {
  greetingMs: 30_000,
  nightIntroMs: 8000,
  mafiaMeetMs: 20000,
  mafiaShotMs: 45_000,
  donCheckMs: 25_000,
  sheriffCheckMs: 30_000,
  doctorHealMs: 30_000,
  nightResolveMs: 7000,
  voteMs: 45_000,
  defenseMs: 30_000,
  voteSpeechMs: 30_000,
  lastWordMs: 30_000,
  cardRequestCooldownMs: 30_000,
};

export interface ServerConfig {
  port: number;
  dbPath: string;
  roomCreateEnabled: boolean;
  trustProxy: boolean;
  baseUrl: string | null;
  /** Каталог собранного клиента; null — статика не раздаётся. */
  staticDir: string | null;
  /** Каталог медиапакета (§4.6.6); null — медиа не раздаётся. */
  mediaDir: string | null;
  limits: LimitSettings;
  gameTiming: GameTimingSettings;
  /** Период TTL-джоба; null — джоб выключен. */
  ttlIntervalMs: number | null;
  roomTtlHours: number;
  gameTtlDays: number;
}

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function readInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveFromRepo(pathValue: string): string {
  return isAbsolute(pathValue) ? pathValue : resolve(REPO_ROOT, pathValue);
}

/** Конфигурация из окружения; `.env` загружается отдельно в `main.ts`. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const staticDirEnv = env.STATIC_DIR?.trim();
  const defaultStatic = fileURLToPath(new URL('../../../apps/web/dist', import.meta.url));
  const staticDir = staticDirEnv ? resolveFromRepo(staticDirEnv) : defaultStatic;
  const mediaDir = resolveFromRepo(env.MEDIA_DIR?.trim() || 'media');

  return {
    port: readInteger(env.PORT, 3000),
    dbPath: resolveFromRepo(env.DB_PATH?.trim() || 'data/mafia.db'),
    roomCreateEnabled: readBoolean(env.ROOM_CREATE_ENABLED, true),
    trustProxy: readBoolean(env.TRUST_PROXY, false),
    // Пустой BASE_URL (в т.ч. «/» из окружения тестов) — всё равно «не задан».
    baseUrl: env.BASE_URL?.trim().replace(/\/+$/, '') || null,
    staticDir: staticDir && existsSync(staticDir) ? staticDir : null,
    mediaDir,
    limits: {
      ...DEFAULT_LIMITS,
      roomCreatePerMinute: readInteger(env.RATE_ROOM_CREATE_MIN, DEFAULT_LIMITS.roomCreatePerMinute),
      roomsPerIp: readInteger(env.RATE_ROOMS_PER_IP, DEFAULT_LIMITS.roomsPerIp),
      joinPerIpPerMinute: readInteger(env.RATE_JOIN_IP_MIN, DEFAULT_LIMITS.joinPerIpPerMinute),
      joinPerSocketPerMinute: readInteger(
        env.RATE_JOIN_SOCKET_MIN,
        DEFAULT_LIMITS.joinPerSocketPerMinute,
      ),
      joinErrorsBeforeBlock: readInteger(
        env.RATE_JOIN_ERRORS_BLOCK,
        DEFAULT_LIMITS.joinErrorsBeforeBlock,
      ),
      joinBlockMs: readInteger(env.RATE_JOIN_BLOCK_MS, DEFAULT_LIMITS.joinBlockMs),
    },
    gameTiming: { ...DEFAULT_GAME_TIMING },
    ttlIntervalMs: 60 * 60 * 1000,
    roomTtlHours: readInteger(env.ROOM_CODE_TTL_H, 24),
    gameTtlDays: readInteger(env.GAME_TTL_D, 30),
  };
}

/** Создаёт каталог БД, если его нет. */
export function ensureDatabaseDirectory(dbPath: string): void {
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}
