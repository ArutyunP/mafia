import { useState } from 'react';
import type { Role } from '../api/protocol';
import { ROLE_GUIDES } from '../lib/role-guides';

/** Памятка существует только внутри открытой карты и скрывается вместе с ней. */
export function RoleGuide({ role }: { role: Role }) {
  const [open, setOpen] = useState(false);
  const guide = ROLE_GUIDES[role];
  return (
    <div className="role-guide">
      <button type="button" className="button button-secondary" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        {open ? 'Скрыть памятку' : 'Как играть за эту роль?'}
      </button>
      {open && (
        <section className="role-guide-content" aria-label="Памятка по роли">
          <h3>Способность</h3>
          <p>{guide.ability}</p>
          <h3>Стратегия</h3>
          <ul>{guide.strategy.map((tip) => <li key={tip}>{tip}</li>)}</ul>
          <h3>Чего избегать</h3>
          <ul>{guide.mistakes.map((tip) => <li key={tip}>{tip}</li>)}</ul>
        </section>
      )}
    </div>
  );
}
