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

export function loadHostToken(): string | null {
  return read(HOST_TOKEN_KEY);
}

export function saveHostToken(token: string): void {
  write(HOST_TOKEN_KEY, token);
}

export function clearHostToken(): void {
  remove(HOST_TOKEN_KEY);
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
