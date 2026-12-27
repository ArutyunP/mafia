/**
 * Хранилище браузера. По требованию приватности здесь только токены
 * и последний ник — ничего о партии и ролях.
 */

const HOST_TOKEN_KEY = 'mafia.host.token';
const LAST_NICK_KEY = 'mafia.nick';
const PLAYER_TOKEN_PREFIX = 'mafia.player.';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Приватный режим или запрет хранилища: сессия живёт до перезагрузки.
  }
}

function remove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // См. write.
  }
}

function playerTokenKey(code: string): string {
  return `${PLAYER_TOKEN_PREFIX}${code.toUpperCase()}`;
}

const HOST_ROOMS_KEY = 'mafia.host.rooms';
const MAX_STORED_ROOMS = 10;

/** Сохранённая комната ведущего в списке «Мои комнаты» (§4.11.5). */
export interface StoredHostRoom {
  code: string;
  hostToken: string;
  createdAt: number;
}

export function loadHostToken(): string | null {
  return read(HOST_TOKEN_KEY);
}

export function saveHostToken(token: string): void {
  write(HOST_TOKEN_KEY, token);
}

export function clearHostToken(): void {
  remove(HOST_TOKEN_KEY);
}

/** Список комнат браузера ведущего; старый одиночный токен мигрируется при чтении. */
export function loadHostRooms(): StoredHostRoom[] {
  const raw = read(HOST_ROOMS_KEY);
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (item): item is StoredHostRoom =>
              typeof item === 'object' &&
              item !== null &&
              typeof (item as StoredHostRoom).code === 'string' &&
              typeof (item as StoredHostRoom).hostToken === 'string',
          )
          .map((item) => ({
            code: item.code,
            hostToken: item.hostToken,
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
          }));
      }
    } catch {
      // Повреждённый список игнорируем.
    }
  }
  const legacy = loadHostToken();
  if (!legacy) {
    return [];
  }
  const migrated: StoredHostRoom[] = [{ code: '', hostToken: legacy, createdAt: Date.now() }];
  write(HOST_ROOMS_KEY, JSON.stringify(migrated));
  return migrated;
}

/** Добавляет комнату в список (или обновляет код у существующей) и делает её активной. */
export function saveHostRoom(code: string, hostToken: string): StoredHostRoom[] {
  const rooms = loadHostRooms().filter(
    (item) => item.hostToken !== hostToken && (code === '' || item.code !== code),
  );
  const next: StoredHostRoom[] = [
    { code: code.toUpperCase(), hostToken, createdAt: Date.now() },
    ...rooms,
  ].slice(0, MAX_STORED_ROOMS);
  write(HOST_ROOMS_KEY, JSON.stringify(next));
  saveHostToken(hostToken);
  return next;
}

/** Уточняет код уже сохранённой комнаты, не меняя порядок и активную комнату. */
export function rememberHostRoomCode(hostToken: string, code: string): StoredHostRoom[] {
  const rooms = loadHostRooms();
  const next = rooms.map((item) =>
    item.hostToken === hostToken ? { ...item, code: code.toUpperCase() } : item,
  );
  write(HOST_ROOMS_KEY, JSON.stringify(next));
  return next;
}

export function removeHostRoom(hostToken: string): StoredHostRoom[] {
  const next = loadHostRooms().filter((item) => item.hostToken !== hostToken);
  write(HOST_ROOMS_KEY, JSON.stringify(next));
  if (loadHostToken() === hostToken) {
    clearHostToken();
  }
  return next;
}

export function loadPlayerToken(code: string): string | null {
  if (!code) {
    return null;
  }
  return read(playerTokenKey(code));
}

export function savePlayerToken(code: string, token: string): void {
  write(playerTokenKey(code), token);
}

export function clearPlayerToken(code: string): void {
  if (code) {
    remove(playerTokenKey(code));
  }
}

export function loadLastNick(): string {
  return read(LAST_NICK_KEY) ?? '';
}

export function saveLastNick(nick: string): void {
  if (nick.trim()) {
    write(LAST_NICK_KEY, nick.trim());
  }
}
