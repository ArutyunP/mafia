import { DomainError, type ErrorCode } from '@mafia/core';
import type { ErrorPayload, ServerErrorCode } from './protocol.js';

const CORE_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'E_PLAYER_COUNT',
  'E_NICK_INVALID',
  'E_COMPOSITION_INVALID',
  'E_SETTINGS_INVALID',
  'E_MODE_INVALID',
  'E_TARGET_INVALID',
  'E_FORBIDDEN',
  'E_NOT_YOUR_TURN',
  'E_ALREADY_ACTED',
  'E_ALREADY_VOTED',
  'E_PHASE_CLOSED',
  'E_VOTE_CLOSED',
  'E_STATE_INVALID',
]);

/** Ошибка серверного слоя с кодом протокола §4.4.2. */
export class ServerError extends Error {
  readonly code: ServerErrorCode;
  readonly details?: string[];

  constructor(code: ServerErrorCode, message: string, details?: string[]) {
    super(message);
    this.name = 'ServerError';
    this.code = code;
    this.details = details;
  }
}

function isServerErrorCode(value: string): value is ServerErrorCode {
  return value.startsWith('E_');
}

export function toErrorPayload(error: unknown): ErrorPayload {
  if (error instanceof ServerError) {
    const payload: ErrorPayload = { code: error.code, message: error.message };
    if (error.details && error.details.length > 0) {
      payload.details = error.details;
    }
    return payload;
  }
  if (error instanceof DomainError && CORE_CODES.has(error.code) && isServerErrorCode(error.code)) {
    return { code: error.code, message: error.message };
  }
  const message = error instanceof Error ? error.message : 'Неизвестная ошибка сервера';
  return { code: 'E_SERVER', message };
}
