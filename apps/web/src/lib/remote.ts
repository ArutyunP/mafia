/**
 * Удалённая игра (`playMode='remote'`, §4.4, UI-12): подсказки приватности и
 * состояние звука на устройстве игрока. Решения — чистые функции, их проверяют
 * тесты; воспроизведение живёт в `audio.ts`, разметка — в `RemoteNotice`.
 */

import type { AudioSnapshot } from './audio';

/** Подсказка на входе: режим ещё неизвестен, поэтому формулировка нейтральная. */
export const REMOTE_ENTRY_HINT =
  'Если играете удалённо, наденьте наушники и не показывайте экран на камеру или стрим.';

/** Подсказка в лобби удалённой игры (§4.6.5, UI-12). */
export const REMOTE_LOBBY_HINT =
  'Удалённая игра: наденьте наушники и не показывайте экран на камеру или стрим.';

/** Подсказка на экране карты P-3: карта только для своего устройства. */
export const REMOTE_CARD_HINT =
  'Карта только для вас: не показывайте экран на камеру или в стрим.';

const HINT_KEY = 'mafia.remote.hint';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function isRemotePlay(playMode: string | null | undefined): boolean {
  return playMode === 'remote';
}

/** `localStorage` браузера или `null` в приватном режиме и в тестах без DOM. */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Подсказка на P-3 показывается один раз на устройство (UI-12). */
export function shouldShowCardHint(storage: StorageLike | null): boolean {
  if (!storage) {
    return true;
  }
  try {
    return storage.getItem(HINT_KEY) === null;
  } catch {
    return true;
  }
}

export function markCardHintShown(storage: StorageLike | null): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(HINT_KEY, '1');
  } catch {
    // Приватный режим: подсказка просто покажется ещё раз.
  }
}

/** Состояние звука на устройстве игрока — текстом, без технических терминов. */
export function remoteAudioStatus(state: AudioSnapshot): string {
  if (!state.supported) {
    return 'Браузер не умеет проигрывать звук — фазы придётся слушать у ведущего.';
  }
  if (state.error !== null) {
    return state.error;
  }
  if (!state.unlocked) {
    return 'Звук выключен: нажмите «Готов», чтобы слышать фразы ведущего.';
  }
  if (state.loading) {
    return `Загружаем звук: ${Math.round(state.progress * 100)}%`;
  }
  if (!state.ready) {
    return 'Готовим медиапакет…';
  }
  return 'Звук готов: фразы ведущего звучат на этом устройстве.';
}

/** Подпись кнопки «Готов» в лобби удалённой игры. */
export function remoteReadyLabel(state: AudioSnapshot): string {
  if (state.unlocked && state.ready) {
    return 'Звук включён';
  }
  if (state.unlocked && state.loading) {
    return 'Загружаем звук…';
  }
  return 'Готов';
}
