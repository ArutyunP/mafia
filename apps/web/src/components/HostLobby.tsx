import { useEffect, useRef, useState } from 'react';
import type {
  BotProfile,
  Composition,
  ErrorPayload,
  RoomStatePayload,
  Settings,
} from '../api/protocol';
import { freeSeats, playerCountHint } from '../lib/format';
import { CompositionEditor } from './CompositionEditor';
import { ErrorBanner, NoticeBanner } from './Banners';
import { HistoryPanel } from './HistoryPanel';
import { QrCode } from './QrCode';
import { ResponsiveDisclosure } from './ResponsiveDisclosure';
import { SeatList } from './SeatList';
import { SettingsPanel } from './SettingsPanel';
import { StartBar } from './StartBar';

interface HostLobbyProps {
  state: RoomStatePayload;
  joinUrl: string;
  connected: boolean;
  error: ErrorPayload | null;
  notice: string | null;
  onDismissError: () => void;
  onDismissNotice: () => void;
  onKick: (playerId: string) => void;
  onMove: (playerId: string, direction: -1 | 1) => void;
  onAddBot?: () => void;
  /** Смена профиля бота в лобби (v0.16, Б-45). */
  onBotProfile?: (playerId: string, profile: BotProfile) => void;
  onNewRoom?: () => void;
  creatingRoom?: boolean;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onCompositionSave: (composition: Composition) => void;
  onStart: () => void;
  savingSettings: boolean;
  savingComposition: boolean;
  starting: boolean;
  busy: boolean;
}

/** Лобби ведущего H-2 + панель настроек и состава H-10. */
export function HostLobby({
  state,
  joinUrl,
  connected,
  error,
  notice,
  onDismissError,
  onDismissNotice,
  onKick,
  onMove,
  onAddBot,
  onBotProfile,
  onNewRoom,
  creatingRoom = false,
  onSettingsChange,
  onCompositionSave,
  onStart,
  savingSettings,
  savingComposition,
  starting,
  busy,
}: HostLobbyProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<number | null>(null);
  const linkRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copyLink = async (): Promise<void> => {
    setCopyFailed(false);
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API недоступен');
      }
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyFailed(true);
      linkRef.current?.focus();
      linkRef.current?.select();
    }
  };

  const shareLink = async (): Promise<void> => {
    try {
      await navigator.share({ title: 'Комната «Мафия»', text: `Код комнаты: ${state.code}`, url: joinUrl });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        await copyLink();
      }
    }
  };

  const total = state.players.length;
  const online = state.players.filter((player) => player.connected).length;
  const hint = playerCountHint(total);
  const free = freeSeats(total);

  return (
    <div className="stack">
      <ErrorBanner error={error} onDismiss={onDismissError} />
      <NoticeBanner notice={notice} onDismiss={onDismissNotice} />

      <section className="panel room-panel" aria-labelledby="room-title">
        <p className="eyebrow">Комната ведущего</p>
        <h2 id="room-title" className="room-code">
          {state.code}
        </h2>
        <div className="room-share">
          <div className="room-link-block">
            <label className="field" htmlFor="join-link">
              <span>Ссылка для игроков</span>
              <input
                id="join-link"
                ref={linkRef}
                readOnly
                value={joinUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
            <button type="button" className="button button-secondary" onClick={() => void copyLink()}>
              {copied ? 'Скопировано' : 'Копировать ссылку'}
            </button>
            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
              <button type="button" className="button button-primary" onClick={() => void shareLink()}>
                Поделиться комнатой
              </button>
            )}
            {copyFailed && (
              <p className="field-error" role="alert">
                Не удалось скопировать — ссылка выделена, скопируйте вручную.
              </p>
            )}
            <p className="muted">
              Игроков: {total} из 20 · на связи {online}
              {free > 0 ? ` · свободно ${free}` : ''}
            </p>
            {hint && <p className="hint hint-warn">{hint}</p>}
            {total > 20 && (
              <p className="field-error" role="alert">
                Больше 20 игроков в комнату не поместится.
              </p>
            )}
          </div>
          <div className="room-qr-disclosure">
            <ResponsiveDisclosure title="QR-код">
              <div className="qr-block">
                <QrCode value={joinUrl} />
                <p className="muted center">Наведите камеру телефона</p>
              </div>
            </ResponsiveDisclosure>
          </div>
        </div>
      </section>

      <section className="panel" aria-labelledby="seats-title">
        <div className="panel-head">
          <h2 id="seats-title">Места в лобби</h2>
          <span className="muted">порядок = номера игроков</span>
        </div>
        <SeatList
          players={state.players}
          hostControls={{ busy, onKick, onMove, onBotProfile }}
        />
        <div className="seat-list-actions">
          {onAddBot && (
            <button
              type="button"
              className="button button-secondary"
              onClick={onAddBot}
              disabled={busy || total >= 20}
            >
              🤖 Добавить бота
            </button>
          )}
          {onNewRoom && (
            <button
              type="button"
              className="button button-quiet"
              onClick={onNewRoom}
              disabled={creatingRoom}
            >
              {creatingRoom ? 'Создаём…' : 'Создать новую комнату'}
            </button>
          )}
        </div>
        <p className="hint">Стрелками меняйте порядок мест; номера пересчитаются 1..N.</p>
      </section>

      <ResponsiveDisclosure title="Настройки комнаты">
        <SettingsPanel
          settings={state.settings}
          saving={savingSettings}
          disabled={busy}
          onChange={onSettingsChange}
        />
      </ResponsiveDisclosure>

      <ResponsiveDisclosure title="Состав ролей">
        <CompositionEditor
          playerCount={total}
          composition={state.compositionPreview}
          saving={savingComposition}
          disabled={busy}
          onSave={onCompositionSave}
        />
      </ResponsiveDisclosure>

      <StartBar
        playerCount={total}
        composition={state.compositionPreview}
        connected={connected}
        starting={starting}
        onStart={onStart}
      />

      <ResponsiveDisclosure title="История партий">
        <HistoryPanel code={state.code} />
      </ResponsiveDisclosure>
    </div>
  );
}
