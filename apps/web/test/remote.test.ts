import { describe, expect, it } from 'vitest';
import type { AudioSnapshot } from '../src/lib/audio';
import {
  isRemotePlay,
  markCardHintShown,
  remoteAudioStatus,
  remoteReadyLabel,
  shouldShowCardHint,
} from '../src/lib/remote';

const base: AudioSnapshot = {
  supported: true,
  unlocked: false,
  ready: false,
  loading: false,
  progress: 0,
  error: null,
  musicId: null,
  musicVolume: 0.55,
  voiceVolume: 1,
};

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('удалённая игра', () => {
  it('распознаёт только режим remote', () => {
    expect(isRemotePlay('remote')).toBe(true);
    expect(isRemotePlay('local')).toBe(false);
    expect(isRemotePlay(null)).toBe(false);
  });

  it('объясняет, почему звука нет', () => {
    expect(remoteAudioStatus({ ...base, supported: false })).toMatch(/не умеет проигрывать звук/);
    expect(remoteAudioStatus({ ...base, error: 'медиапакет не загрузился' })).toBe(
      'медиапакет не загрузился',
    );
    expect(remoteAudioStatus(base)).toMatch(/нажмите «Готов»/);
  });

  it('показывает прогресс предзагрузки и готовность', () => {
    expect(
      remoteAudioStatus({ ...base, unlocked: true, loading: true, progress: 0.42 }),
    ).toBe('Загружаем звук: 42%');
    expect(remoteAudioStatus({ ...base, unlocked: true, ready: true })).toMatch(/Звук готов/);
  });

  it('подписывает кнопку «Готов» по состоянию звука', () => {
    expect(remoteReadyLabel(base)).toBe('Готов');
    expect(remoteReadyLabel({ ...base, unlocked: true, loading: true, progress: 0.5 })).toBe(
      'Загружаем звук…',
    );
    expect(remoteReadyLabel({ ...base, unlocked: true, ready: true })).toBe('Звук включён');
  });

  it('подсказка P-3 показывается один раз на устройство', () => {
    const storage = memoryStorage();
    expect(shouldShowCardHint(storage)).toBe(true);

    markCardHintShown(storage);
    expect(storage.data.get('mafia.remote.hint')).toBe('1');
    expect(shouldShowCardHint(storage)).toBe(false);
  });

  it('не падает без хранилища и при запрете записи', () => {
    expect(shouldShowCardHint(null)).toBe(true);
    expect(() => markCardHintShown(null)).not.toThrow();

    const broken = {
      getItem: () => {
        throw new Error('запрещено');
      },
      setItem: () => {
        throw new Error('запрещено');
      },
    };
    expect(shouldShowCardHint(broken)).toBe(true);
    expect(() => markCardHintShown(broken)).not.toThrow();
  });
});
