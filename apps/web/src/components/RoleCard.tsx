import type { Role } from '../api/protocol';
import { formatClock } from '../lib/format';
import { AUTO_HIDE_MS, useHoldReveal } from '../lib/useHoldReveal';

interface RoleCardProps {
  role: Role;
  roleName: string;
  /** false — карта уже открывалась и ждёт разрешения ведущего на повтор. */
  canReveal: boolean;
  /** Пояснение, почему карту сейчас не открыть. */
  blockedHint?: string;
  seat: number;
  nick: string;
  autoHideMs?: number;
  onReveal: (holdMs: number) => Promise<boolean>;
}

const ROLE_DESCRIPTIONS: Record<Role, string> = {
  civilian: 'Мирный житель. Днём ищите мафию и голосуйте.',
  mafia: 'Мафия. Ночью выбираете жертву вместе со своими.',
  don: 'Дон мафии. Ночью ищете шерифа и стреляете вместе с мафией.',
  sheriff: 'Шериф. Ночью проверяете одного игрока: мафия он или нет.',
  doctor: 'Доктор. Ночью лечите одного игрока от выстрела.',
};

/**
 * Карта роли P-3: открывается удержанием, скрывается сама через 20 секунд.
 * Водяной знак с ником, местом и временем мешает показать скриншот чужой карты.
 */
export function RoleCard({
  role,
  roleName,
  canReveal,
  blockedHint,
  seat,
  nick,
  autoHideMs = AUTO_HIDE_MS,
  onReveal,
}: RoleCardProps) {
  const reveal = useHoldReveal({ enabled: canReveal, autoHideMs, onReveal });

  return (
    <section className="panel role-card-panel" aria-labelledby="role-card-title">
      <p className="eyebrow">Только для вас</p>
      <h2 id="role-card-title">Карта роли</h2>

      {reveal.visible ? (
        <div className={`role-face role-face-${role}`} role="group" aria-label={`Ваша роль: ${roleName}`}>
          <p className="role-name">{roleName}</p>
          <p className="role-description">{ROLE_DESCRIPTIONS[role]}</p>
          <p className="role-watermark">
            {nick} · №{seat} · {formatClock(reveal.viewedAt)}
          </p>
          <button type="button" className="button button-secondary" onClick={reveal.hide}>
            Скрыть карту
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`role-hold${reveal.pressing ? ' is-pressing' : ''}`}
            disabled={!canReveal}
            onPointerDown={(event) => {
              event.preventDefault();
              reveal.start();
            }}
            onPointerUp={reveal.cancel}
            onPointerLeave={reveal.cancel}
            onPointerCancel={reveal.cancel}
            onContextMenu={(event) => event.preventDefault()}
          >
            {reveal.pressing ? 'Держите…' : 'Удерживайте, чтобы увидеть роль'}
          </button>
          {canReveal ? (
            <p className="hint">Не показывайте экран соседям: карта скроется сама через 20 секунд.</p>
          ) : (
            blockedHint && <p className="hint hint-warn">{blockedHint}</p>
          )}
        </>
      )}
    </section>
  );
}
