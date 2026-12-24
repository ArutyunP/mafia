import type { Role, TeammateView } from '../api/protocol';
import { isMafiaRole } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';
import { AUTO_HIDE_MS, useHoldReveal } from '../lib/useHoldReveal';

interface MafiaTeamScreenProps {
  role: Role;
  teammates: TeammateView[];
  deadlineAt: number | null;
  selfSeat: number;
}

/**
 * Экран «свои» P-6: только мафия и дон, только в фазе знакомства.
 * Список скрыт, пока игрок не удержит палец; прячется по дедлайну фазы.
 */
export function MafiaTeamScreen({ role, teammates, deadlineAt, selfSeat }: MafiaTeamScreenProps) {
  const allowed = isMafiaRole(role);
  const autoHideMs = deadlineAt === null ? AUTO_HIDE_MS : Math.max(0, deadlineAt - Date.now());
  const reveal = useHoldReveal({ enabled: allowed, autoHideMs, onReveal: async () => true });
  const remaining = useCountdown(deadlineAt);

  if (!allowed) {
    return null;
  }

  return (
    <section className="panel mafia-team-panel" aria-labelledby="mafia-team-title">
      <p className="eyebrow">Знакомство</p>
      <h2 id="mafia-team-title">Свои</h2>
      <p className="muted">Запомните своих. Днём выдавать их нельзя.</p>

      {reveal.visible ? (
        <div className="mafia-team">
          <ul className="mafia-list">
            {teammates.map((mate) => (
              <li key={mate.seat} className="mafia-member">
                <span className="mafia-seat">№{mate.seat}</span>
                <span className="mafia-nick">{mate.nick}</span>
                {mate.isDon && <span className="mafia-don">дон</span>}
                {mate.seat === selfSeat && <span className="mafia-self">вы</span>}
              </li>
            ))}
          </ul>
          <p className="hint">До конца знакомства: {remaining} с</p>
          <button type="button" className="button button-secondary" onClick={reveal.hide}>
            Скрыть
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`role-hold${reveal.pressing ? ' is-pressing' : ''}`}
            onPointerDown={(event) => {
              event.preventDefault();
              reveal.start();
            }}
            onPointerUp={reveal.cancel}
            onPointerLeave={reveal.cancel}
            onPointerCancel={reveal.cancel}
            onContextMenu={(event) => event.preventDefault()}
          >
            {reveal.pressing ? 'Держите…' : 'Удерживайте, чтобы увидеть своих'}
          </button>
          <p className="hint">Экран скроется сам, когда закончится знакомство.</p>
        </>
      )}
    </section>
  );
}
