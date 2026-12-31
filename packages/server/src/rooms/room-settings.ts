import { DEFAULT_SETTINGS, type Composition, type Settings } from '@mafia/core';

/**
 * Настройки комнаты = настройки партии (§4.3) + выбранный ведущим состав.
 * `composition = null` — состав считается по формуле §4.2.1 от текущего N.
 */
export interface RoomSettingsData extends Settings {
  composition: Composition | null;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettingsData = {
  ...DEFAULT_SETTINGS,
  // Этап 1.3: новые комнаты играют с очередью ходов в знакомстве и дне.
  turnMode: true,
  composition: null,
};

export function isComposition(value: unknown): value is Composition {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (['mafia', 'don', 'sheriff', 'doctor', 'civilian'] as const).every((key) =>
    Number.isInteger(record[key]),
  );
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Читает JSON настроек из БД, подставляя безопасные значения по умолчанию. */
export function parseRoomSettings(raw: string): RoomSettingsData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_ROOM_SETTINGS };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ...DEFAULT_ROOM_SETTINGS };
  }
  const record = parsed as Record<string, unknown>;
  return {
    playMode: record.playMode === 'remote' ? 'remote' : 'local',
    votingMode: record.votingMode === 'app' ? 'app' : 'host',
    dayTimerSec:
      typeof record.dayTimerSec === 'number' && Number.isInteger(record.dayTimerSec)
        ? record.dayTimerSec
        : DEFAULT_SETTINGS.dayTimerSec,
    revealEliminatedRole: pickBoolean(
      record.revealEliminatedRole,
      DEFAULT_SETTINGS.revealEliminatedRole,
    ),
    highlightAction: pickBoolean(record.highlightAction, DEFAULT_SETTINGS.highlightAction),
    vibration: pickBoolean(record.vibration, DEFAULT_SETTINGS.vibration),
    turnMode: pickBoolean(record.turnMode, true),
    composition: isComposition(record.composition) ? record.composition : null,
  };
}

export function settingsPart(settings: RoomSettingsData): Settings {
  return {
    playMode: settings.playMode,
    votingMode: settings.votingMode,
    dayTimerSec: settings.dayTimerSec,
    revealEliminatedRole: settings.revealEliminatedRole,
    highlightAction: settings.highlightAction,
    vibration: settings.vibration,
    turnMode: settings.turnMode ?? true,
  };
}
