import type { Role } from '../api/protocol';

const CARDS: Record<Role, readonly [string, ...string[]]> = {
  civilian: ['civilian-1', 'civilian-2', 'civilian-3', 'civilian-4', 'civilian-5'],
  mafia: ['mafia-1', 'mafia-2'],
  don: ['don-1'],
  sheriff: ['sheriff-1'],
  doctor: ['doctor-1', 'doctor-2'],
};

/** Одна и та же карта для места на протяжении партии. */
function cardFor(role: Role, seed: string): string {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const cards = CARDS[role];
  return cards[(hash >>> 0) % cards.length] ?? cards[0];
}

/** Карта загружается только после разрешённого открытия. */
export function RolePortrait({ role, seed }: { role: Role; seed: string }) {
  return <img className="role-portrait" src={`/role-cards/karti/${cardFor(role, seed)}.jpg`}
    alt="" aria-hidden="true" />;
}
