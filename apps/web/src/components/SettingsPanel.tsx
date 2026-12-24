import { useEffect, useState } from 'react';
import type { Settings } from '../api/protocol';
import { clampDayTimer, toggleDayTimer } from '../lib/settings';

interface SettingsPanelProps {
  settings: Settings;
  saving: boolean;
  disabled?: boolean;
  onChange: (patch: Partial<Settings>) => void;
}

/**
 * Панель H-10: режимы, таймер речи и флаги приватности.
 * Значения меняются сразу; сохранение и откат — на странице ведущего.
 */
export function SettingsPanel({ settings, saving, disabled, onChange }: SettingsPanelProps) {
  const remote = settings.playMode === 'remote';
  const timerOn = settings.dayTimerSec > 0;
  const locked = saving || disabled === true;

  return (
    <section className="panel" aria-labelledby="settings-title">
      <div className="panel-head">
        <h2 id="settings-title">Настройки комнаты</h2>
        {saving && <span className="muted">сохраняем…</span>}
      </div>

      <fieldset className="field-group" disabled={locked}>
        <legend>Режим игры</legend>
        <label className="choice">
          <input
            type="radio"
            name="playMode"
            value="local"
            checked={settings.playMode === 'local'}
            onChange={() => onChange({ playMode: 'local' })}
          />
          <span>В одном помещении</span>
        </label>
        <label className="choice">
          <input
            type="radio"
            name="playMode"
            value="remote"
            checked={settings.playMode === 'remote'}
            onChange={() => onChange({ playMode: 'remote' })}
          />
          <span>Удалённо — у каждого свой экран</span>
        </label>
      </fieldset>

      <fieldset className="field-group" disabled={locked}>
        <legend>Голосование</legend>
        <label className="choice">
          <input
            type="radio"
            name="votingMode"
            value="host"
            checked={settings.votingMode === 'host'}
            disabled={remote}
            onChange={() => onChange({ votingMode: 'host' })}
          />
          <span>Считает и вводит ведущий</span>
        </label>
        <label className="choice">
          <input
            type="radio"
            name="votingMode"
            value="app"
            checked={settings.votingMode === 'app'}
            onChange={() => onChange({ votingMode: 'app' })}
          />
          <span>Голосуют с телефонов</span>
        </label>
        {remote && (
          <p className="hint">В удалённой игре голосование только с телефонов — режим зафиксирован.</p>
        )}
      </fieldset>

      <fieldset className="field-group" disabled={locked}>
        <legend>Таймер речи</legend>
        <label className="choice">
          <input
            type="checkbox"
            checked={timerOn}
            onChange={(event) => onChange(toggleDayTimer(settings, event.target.checked))}
          />
          <span>Ограничивать речь по времени</span>
        </label>
        {timerOn && (
          <TimerField
            value={settings.dayTimerSec}
            disabled={locked}
            onCommit={(value) => onChange({ dayTimerSec: clampDayTimer(value) })}
          />
        )}
        <p className="hint">0 — таймер выключен; по умолчанию при включении — 60 секунд.</p>
      </fieldset>

      <fieldset className="field-group" disabled={locked}>
        <legend>Приватность и подсказки</legend>
        <label className="choice">
          <input
            type="checkbox"
            checked={settings.revealEliminatedRole}
            onChange={(event) => onChange({ revealEliminatedRole: event.target.checked })}
          />
          <span>Раскрывать роль выбывших</span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={settings.highlightAction}
            onChange={(event) => onChange({ highlightAction: event.target.checked })}
          />
          <span>Подсвечивать доступное действие</span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={settings.vibration}
            onChange={(event) => onChange({ vibration: event.target.checked })}
          />
          <span>Вибрация в начале фазы</span>
        </label>
        <p className="hint">Вибрация по умолчанию выключена: в локальной игре она может выдать роль.</p>
      </fieldset>
    </section>
  );
}

interface TimerFieldProps {
  value: number;
  disabled: boolean;
  onCommit: (value: number) => void;
}

/** Поле секунд с фиксацией по Enter/уходу фокуса, чтобы не отправлять каждую цифру. */
function TimerField({ value, disabled, onCommit }: TimerFieldProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (): void => {
    const parsed = Number.parseInt(draft, 10);
    const next = clampDayTimer(Number.isNaN(parsed) ? 0 : parsed);
    setDraft(String(next));
    if (next !== value) {
      onCommit(next);
    }
  };

  return (
    <label className="number-row">
      <span>Секунд на игрока</span>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={300}
        step={5}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}
