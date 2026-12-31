import type { Role } from '../api/protocol';
import { formatClock } from '../lib/format';
import { AUTO_HIDE_MS, useHoldReveal } from '../lib/useHoldReveal';
import { RoleCardBack } from './RoleCardBack';
import { RoleGuide } from './RoleGuide';
import { RolePortrait } from './RolePortrait';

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
  portraitSeed?: string;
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
 * Карта роли открывается нажатием и скрывается через 10 секунд.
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
  portraitSeed = `${seat}:${nick}`,
  onReveal,
}: RoleCardProps) {
  const reveal = useHoldReveal({ enabled: canReveal, autoHideMs, onReveal, holdMs: 0 });

  return (
    <section className="panel role-card-panel" aria-labelledby="role-card-title">
      <p className="eyebrow">Только для вас</p>
      <h2 id="role-card-title">Карта роли</h2>

      {reveal.visible ? (
        <div className={`role-face role-face-${role}`} role="group" aria-label={`Ваша роль: ${roleName}`}>
          <button type="button" className="role-reveal" onClick={reveal.hide}
            aria-label={`Скрыть карту: ${roleName}`}>
            <RolePortrait role={role} seed={portraitSeed} />
            <span className="role-hold role-reveal-back" aria-hidden="true">
              <RoleCardBack seat={seat} nick={nick} />
            </span>
          </button>
          <p className="role-name">{roleName}</p>
          <p className="role-description">{ROLE_DESCRIPTIONS[role]}</p>
          <p className="role-watermark">
            {nick} · №{seat} · {formatClock(reveal.viewedAt)}
          </p>
          <RoleGuide role={role} />
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`role-hold${reveal.pressing ? ' is-pressing' : ''}`}
            disabled={!canReveal}
            aria-label="Нажмите, чтобы увидеть роль"
            onClick={reveal.start}
            onContextMenu={(event) => event.preventDefault()}
          >
            <RoleCardBack seat={seat} nick={nick} />
          </button>
          {canReveal ? (
            <>
              <p className="hint center">Нажмите на карту, чтобы раскрыть свою роль.</p>
              <p className="hint">Карта скроется через 10 секунд или при повторном нажатии.</p>
            </>
          ) : (
            blockedHint && <p className="hint hint-warn">{blockedHint}</p>
          )}
        </>
      )}
    </section>
  );
}
