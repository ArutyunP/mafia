import { useEffect, useState } from 'react';
import type { Composition } from '../api/protocol';
import {
  compositionSum,
  defaultComposition,
  isDefaultComposition,
  validateComposition,
} from '../lib/composition';

interface CompositionEditorProps {
  playerCount: number;
  composition: Composition;
  saving: boolean;
  disabled?: boolean;
  onSave: (composition: Composition) => void;
}

interface RoleField {
  key: keyof Composition;
  label: string;
  max: number;
}

const ROLE_FIELDS: RoleField[] = [
  { key: 'mafia', label: 'Мафия (включая дона)', max: 20 },
  { key: 'don', label: 'Дон', max: 1 },
  { key: 'sheriff', label: 'Шериф', max: 1 },
  { key: 'doctor', label: 'Доктор', max: 1 },
  { key: 'civilian', label: 'Мирные', max: 20 },
];

/** Редактор состава H-10: формула, ручная правка, сумма и проверки §4.2.2. */
export function CompositionEditor({
  playerCount,
  composition,
  saving,
  disabled,
  onSave,
}: CompositionEditorProps) {
  const [draft, setDraft] = useState<Composition>(composition);
  const serverKey = `${composition.mafia}:${composition.don}:${composition.sheriff}:${composition.doctor}:${composition.civilian}:${playerCount}`;

  // Состав на сервере изменился (вход/выход игрока, сохранение) — синхронизируем черновик.
  useEffect(() => {
    setDraft(composition);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const validation = validateComposition(draft, playerCount);
  const sum = compositionSum(draft);
  const formula = isDefaultComposition(composition, playerCount);
  const changed =
    draft.mafia !== composition.mafia ||
    draft.don !== composition.don ||
    draft.sheriff !== composition.sheriff ||
    draft.doctor !== composition.doctor ||
    draft.civilian !== composition.civilian;
  const locked = saving || disabled === true;

  const update = (key: keyof Composition, value: number): void => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const resetToFormula = (): void => {
    setDraft(defaultComposition(playerCount));
  };

  return (
    <section className="panel" aria-labelledby="composition-title">
      <div className="panel-head">
        <h2 id="composition-title">Состав ролей</h2>
        <span className={`badge ${formula ? 'badge-formula' : 'badge-manual'}`}>
          {formula ? 'по формуле' : 'ручной'}
        </span>
      </div>
      <p className="hint">
        Дон входит в число мафии: при доне 1 обычных мафий на одну меньше. Формула:
        мафия = ⌊N/3⌋, дон при мафии ≥ 3, шериф при N ≥ 6, доктор всегда.
      </p>

      <div className="stepper-grid">
        {ROLE_FIELDS.map((field) => (
          <Stepper
            key={field.key}
            label={field.label}
            value={draft[field.key]}
            max={field.max}
            disabled={locked}
            onChange={(value) => update(field.key, value)}
          />
        ))}
      </div>

      <p className={`sum-line ${sum === playerCount ? 'is-ok' : 'is-bad'}`}>
        Сумма: {sum} из {playerCount}
      </p>

      {validation.errors.length > 0 && (
        <ul className="validation-list validation-errors" aria-label="Ошибки состава">
          {validation.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
      {validation.warnings.length > 0 && (
        <ul className="validation-list validation-warnings" aria-label="Предупреждения состава">
          {validation.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      <div className="button-row">
        <button type="button" className="button button-quiet" disabled={locked} onClick={resetToFormula}>
          Сбросить к формуле
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={locked || !changed || !validation.valid}
          onClick={() => onSave(draft)}
        >
          {saving ? 'Сохраняем…' : changed ? 'Сохранить состав' : 'Состав сохранён'}
        </button>
      </div>
      {changed && <p className="hint">Изменения вступят в силу после «Сохранить состав».</p>}
    </section>
  );
}

interface StepperProps {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}

/** Кнопки «−/＋» рассчитаны на палец: 44×44 px, без drag. */
function Stepper({ label, value, max, disabled, onChange }: StepperProps) {
  const clamp = (next: number): number => Math.min(max, Math.max(0, next));
  return (
    <div className="stepper">
      <span className="stepper-label">{label}</span>
      <div className="stepper-controls">
        <button
          type="button"
          className="icon-button"
          aria-label={`Меньше: ${label}`}
          disabled={disabled || value <= 0}
          onClick={() => onChange(clamp(value - 1))}
        >
          −
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={max}
          value={value}
          aria-label={label}
          disabled={disabled}
          onChange={(event) => {
            const parsed = Number.parseInt(event.target.value, 10);
            onChange(clamp(Number.isNaN(parsed) ? 0 : parsed));
          }}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={`Больше: ${label}`}
          disabled={disabled || value >= max}
          onClick={() => onChange(clamp(value + 1))}
        >
          +
        </button>
      </div>
    </div>
  );
}
