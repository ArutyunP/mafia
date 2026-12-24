import { useState, type FormEvent } from 'react';
import type { ErrorPayload } from '../api/protocol';
import { filterCodeInput, validateCode, validateNick } from '../lib/format';
import { ErrorBanner } from './Banners';

interface PlayerEntryProps {
  initialCode?: string;
  initialNick?: string;
  busy: boolean;
  error: ErrorPayload | null;
  onSubmit: (code: string, nick: string) => void;
  onDismissError?: () => void;
}

/** Экран входа игрока P-1: код комнаты и ник. */
export function PlayerEntry({
  initialCode = '',
  initialNick = '',
  busy,
  error,
  onSubmit,
  onDismissError,
}: PlayerEntryProps) {
  const [code, setCode] = useState(filterCodeInput(initialCode));
  const [nick, setNick] = useState(initialNick);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nickError, setNickError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const codeCheck = validateCode(code);
    const nickCheck = validateNick(nick);
    setCodeError(codeCheck.ok ? null : codeCheck.message ?? 'Проверьте код');
    setNickError(nickCheck.ok ? null : nickCheck.message ?? 'Проверьте ник');
    if (!codeCheck.ok || !nickCheck.ok) {
      return;
    }
    onSubmit(codeCheck.value, nickCheck.value);
  };

  return (
    <section className="panel entry-panel" aria-labelledby="entry-title">
      <h2 id="entry-title">Вход в игру</h2>
      <p className="hint">Введите код комнаты с экрана ведущего и свой ник.</p>

      <ErrorBanner error={error} onDismiss={onDismissError} />

      <form className="form" onSubmit={submit} noValidate>
        <label className="field" htmlFor="room-code">
          <span>Код комнаты</span>
          <input
            id="room-code"
            name="code"
            className="code-input"
            value={code}
            onChange={(event) => {
              setCode(filterCodeInput(event.target.value));
              setCodeError(null);
            }}
            placeholder="ABC234"
            maxLength={6}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={codeError !== null}
            aria-describedby={codeError ? 'room-code-error' : undefined}
            disabled={busy}
          />
        </label>
        {codeError && (
          <p className="field-error" id="room-code-error" role="alert">
            {codeError}
          </p>
        )}

        <label className="field" htmlFor="nick">
          <span>Ник (1–16 символов)</span>
          <input
            id="nick"
            name="nick"
            value={nick}
            onChange={(event) => {
              setNick(event.target.value);
              setNickError(null);
            }}
            placeholder="Как вас называть"
            maxLength={16}
            autoComplete="nickname"
            aria-invalid={nickError !== null}
            aria-describedby={nickError ? 'nick-error' : undefined}
            disabled={busy}
          />
        </label>
        {nickError && (
          <p className="field-error" id="nick-error" role="alert">
            {nickError}
          </p>
        )}

        <button type="submit" className="button button-primary button-large" disabled={busy}>
          {busy ? 'Входим…' : 'Войти в игру'}
        </button>
      </form>
    </section>
  );
}
