import type { Composition, Settings } from '../api/protocol';
import { validateComposition } from './composition';

/**
 * Чистые правила панели настроек H-10: какие поля менять вместе и когда
 * кнопка «Начать игру» заблокирована.
 */

export interface NormalizedSettings {
  /** Патч, который реально уйдёт на сервер. */
  patch: Partial<Settings>;
  /** Настройки для оптимистичного отображения. */
  settings: Settings;
}

/**
 * В удалённой игре голосование только с телефонов (§4.4.1).
 * Если ведущий включает `remote`, `votingMode` принудительно становится `app`.
 */
export function normalizeSettingsPatch(
  current: Settings,
  patch: Partial<Settings>,
): NormalizedSettings {
  const next: Settings = { ...current, ...patch };
  const effectivePatch: Partial<Settings> = { ...patch };

  if (next.playMode === 'remote' && next.votingMode !== 'app') {
    next.votingMode = 'app';
    effectivePatch.votingMode = 'app';
  }

  return { patch: effectivePatch, settings: next };
}

/**
 * Включение таймера речи: 60 секунд по умолчанию, выключение — 0.
 * Ранее заданное положительное значение сохраняется.
 */
export function toggleDayTimer(current: Settings, enabled: boolean): Partial<Settings> {
  if (!enabled) {
    return { dayTimerSec: 0 };
  }
  return { dayTimerSec: current.dayTimerSec > 0 ? current.dayTimerSec : 60 };
}

export function clampDayTimer(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(300, Math.max(0, Math.round(value)));
}

export interface StartCheckInput {
  playerCount: number;
  composition: Composition;
  connected: boolean;
}

/** Причина, по которой старт недоступен; null — можно начинать (§4.5.1, H-2). */
export function startBlockReason(input: StartCheckInput): string | null {
  const { playerCount, composition, connected } = input;
  if (!connected) {
    return 'Нет соединения с сервером — кнопка станет активной после переподключения';
  }
  if (playerCount < 5) {
    return `Нужно минимум 5 игроков — сейчас ${playerCount}`;
  }
  if (playerCount > 20) {
    return `Максимум 20 игроков — сейчас ${playerCount}`;
  }
  const validation = validateComposition(composition, playerCount);
  if (!validation.valid) {
    const first = validation.errors[0];
    return first
      ? `Состав не подходит: ${first}`
      : 'Состав не подходит — откройте настройки состава';
  }
  return null;
}

/** Короткая сводка режимов для лобби. */
export function settingsSummary(settings: Settings): string {
  const play = settings.playMode === 'remote' ? 'удалённо' : 'в одном помещении';
  const vote = settings.votingMode === 'app' ? 'голосование с телефонов' : 'голосует ведущий';
  const timer =
    settings.dayTimerSec > 0 ? `речь ${settings.dayTimerSec} с` : 'таймер речи выключен';
  return `${play}; ${vote}; ${timer}`;
}
