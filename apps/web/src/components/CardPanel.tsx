import type { Role } from '../api/protocol';
import { RoleCard } from './RoleCard';

interface CardPanelProps {
  role: Role;
  roleName: string;
  seat: number;
  nick: string;
  views: number;
  limit: number;
  /** Ведущий разрешил повторный показ. */
  granted: boolean;
  /** Запрос отправлен и ждёт решения ведущего. */
  pending: boolean;
  /** Ведущий отказал в последнем запросе. */
  denied: boolean;
  retryAfterMs: number;
  requesting: boolean;
  onReveal: (holdMs: number) => Promise<boolean>;
  onRequest: () => void;
}

/**
 * Карта роли вместе с правилами повторов: первый показ бесплатный, дальше —
 * только с разрешения ведущего, всего не больше трёх показов за партию.
 */
export function CardPanel({
  role,
  roleName,
  seat,
  nick,
  views,
  limit,
  granted,
  pending,
  denied,
  retryAfterMs,
  requesting,
  onReveal,
  onRequest,
}: CardPanelProps) {
  const atLimit = views >= limit;
  const canReveal = views === 0 || (granted && !atLimit);
  const retrySeconds = Math.ceil(retryAfterMs / 1000);

  let blockedHint: string | undefined;
  if (atLimit) {
    blockedHint = `Лимит показов исчерпан: ${limit} за партию.`;
  } else if (granted) {
    blockedHint = 'Ведущий разрешил повтор — удерживайте карту.';
  } else if (pending) {
    blockedHint = 'Ждём ведущего…';
  } else if (denied) {
    blockedHint = 'Ведущий не разрешил повтор.';
  } else if (retrySeconds > 0) {
    blockedHint = `Повторный запрос будет доступен через ${retrySeconds} с.`;
  } else if (views > 0) {
    blockedHint = 'Карта уже открывалась. Попросите ведущего показать её ещё раз.';
  }

  return (
    <div className="stack">
      <RoleCard
        role={role}
        roleName={roleName}
        canReveal={canReveal}
        blockedHint={blockedHint}
        seat={seat}
        nick={nick}
        onReveal={onReveal}
      />

      <section className="panel card-controls" aria-label="Просмотры карты">
        <p className="muted">
          Просмотров карты: {views} из {limit}
        </p>

        {views > 0 && !atLimit && !granted && (
          <button
            type="button"
            className="button button-secondary"
            disabled={pending || requesting || retrySeconds > 0}
            onClick={onRequest}
          >
            {pending
              ? 'Ждём ведущего…'
              : requesting
                ? 'Отправляем запрос…'
                : retrySeconds > 0
                  ? `Запросить можно через ${retrySeconds} с`
                  : 'Попросить карту ещё раз'}
          </button>
        )}

        {pending && <p className="hint" role="status">Запрос у ведущего. Ждём ведущего…</p>}
        {denied && !pending && <p className="hint hint-warn">Ведущий не разрешил повтор.</p>}
        {atLimit && <p className="hint hint-warn">Лимит показов исчерпан — карту больше не открыть.</p>}
      </section>
    </div>
  );
}
