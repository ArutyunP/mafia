import { useEffect, useState, type ReactNode } from 'react';
import { audioEngine, type AudioSnapshot } from '../lib/audio';

/** Подписка на состояние звука; экземпляр общий на страницу. */
export function useAudioState(): AudioSnapshot {
  const [state, setState] = useState<AudioSnapshot>(() => audioEngine.state);
  useEffect(() => {
    return audioEngine.subscribe(setState);
  }, []);
  return state;
}

interface SoundPanelProps {
  /** Компактный вид для лобби и пульта. */
  compact?: boolean;
  onUnlock?: () => void;
}

/** H-11: разблокировка звука, громкость музыки и голоса, тест. */
export function SoundPanel({ compact = false, onUnlock }: SoundPanelProps) {
  const state = useAudioState();

  if (!state.supported) {
    return (
      <section className={compact ? 'sound-panel is-compact' : 'panel sound-panel'}>
        <p className="hint hint-warn">
          Браузер не поддерживает звук. Ведущий читает объявления с подсказки на экране.
        </p>
      </section>
    );
  }

  return (
    <section
      className={compact ? 'sound-panel is-compact' : 'panel sound-panel'}
      aria-labelledby="sound-title"
    >
      <h2 id="sound-title">Звук</h2>
      {!state.unlocked ? (
        <>
          <p className="hint">
            Звук включится только после нажатия — так требуют браузеры. Нажмите и проверьте
            громкость.
          </p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              void audioEngine.unlock();
              onUnlock?.();
            }}
          >
            Включить звук
          </button>
        </>
      ) : (
        <>
          {state.loading && (
            <p className="hint" role="status">
              Загружаем звук: {Math.round(state.progress * 100)}%
            </p>
          )}
          {state.error && (
            <p className="hint hint-warn">
              Звук недоступен: {state.error}. Партия продолжится — читайте объявления вручную.
            </p>
          )}
          {state.ready && (
            <>
              <SoundControls compact={compact}>
              <label className="field">
                <span>Музыка: {Math.round(state.musicVolume * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(state.musicVolume * 100)}
                  onChange={(event) => audioEngine.setMusicVolume(Number(event.target.value) / 100)}
                />
              </label>
              <label className="field">
                <span>Голос: {Math.round(state.voiceVolume * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(state.voiceVolume * 100)}
                  onChange={(event) => audioEngine.setVoiceVolume(Number(event.target.value) / 100)}
                />
              </label>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => audioEngine.playPhrase('P21', { duck: true })}
              >
                Тест звука
              </button>
              </SoundControls>
            </>
          )}
        </>
      )}
    </section>
  );
}

function SoundControls({ compact, children }: { compact: boolean; children: ReactNode }) {
  return compact ? (
    <details className="sound-controls">
      <summary>Громкость и проверка звука</summary>
      {children}
    </details>
  ) : <>{children}</>;
}
