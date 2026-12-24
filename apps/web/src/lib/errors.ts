import type { ErrorPayload, ServerErrorCode } from '../api/protocol';

/**
 * Человеческие тексты ошибок протокола §4.4.2. Серверные сообщения
 * используются как запасной вариант, детали добавляются списком.
 */
const MESSAGES: Partial<Record<ServerErrorCode, string>> = {
  E_BAD_CODE: 'Комната не найдена. Проверьте код комнаты.',
  E_ROOM_FULL: 'В комнате уже 20 игроков — свободных мест нет.',
  E_GAME_STARTED: 'Партия уже началась — войти или изменить лобби нельзя.',
  E_NICK_INVALID: 'Ник должен быть от 1 до 16 символов.',
  E_PLAYER_COUNT: 'Для старта нужно от 5 до 20 игроков.',
  E_COMPOSITION_INVALID: 'Состав не проходит проверку — исправьте количество ролей.',
  E_SETTINGS_INVALID: 'Настройка не принята: проверьте значение.',
  E_MODE_INVALID: 'В удалённой игре голосование только с телефонов.',
  E_FORBIDDEN: 'Действие недоступно: нет прав или сессия устарела.',
  E_RATE_LIMIT: 'Слишком много попыток. Подождите минуту и повторите.',
  E_NOT_FOUND: 'Комната или игрок не найдены.',
  E_STATE_INVALID: 'Состояние комнаты изменилось — обновите страницу.',
  E_SERVER: 'Ошибка сервера. Попробуйте ещё раз.',
};

export function errorText(error: ErrorPayload): string {
  const base = MESSAGES[error.code] ?? error.message;
  const details = error.details?.map((item) => item.trim()).filter(Boolean) ?? [];
  if (details.length === 0) {
    return base;
  }
  return `${base} ${details.join('; ')}`;
}

/** Текст для баннера: основная причина + перечисление деталей. */
export function errorDetails(error: ErrorPayload): string[] {
  return error.details?.map((item) => item.trim()).filter(Boolean) ?? [];
}
