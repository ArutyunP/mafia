import type { Role } from '../api/protocol';
import { RoleCard } from './RoleCard';

interface CardPanelProps {
  role: Role;
  roleName: string;
  seat: number;
  nick: string;
  /** Сколько раз игрок открывал карту (счётчик для ведущего). */
  views: number;
  portraitSeed?: string;
  onReveal: (holdMs: number) => Promise<boolean>;
}

/**
 * Карта роли: с этапа 1.3.1 открывается в любой момент без ограничений
 * и без запроса ведущему.
 */
export function CardPanel({
  role,
  roleName,
  seat,
  nick,
  views,
  portraitSeed,
  onReveal,
}: CardPanelProps) {
  return (
    <div className="stack">
      <RoleCard
        role={role}
        roleName={roleName}
        seat={seat}
        nick={nick}
        portraitSeed={portraitSeed}
        onReveal={onReveal}
      />

      <section className="panel card-controls" aria-label="Просмотры карты">
        <p className="muted">Просмотров карты: {views}</p>
      </section>
    </div>
  );
}
