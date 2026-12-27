interface GreetingPanelProps {
  seat: number | null;
  nick: string;
}

/** P-12: знакомство после раздачи карт и до первой ночи. */
export function GreetingPanel({ seat, nick }: GreetingPanelProps) {
  return (
    <section className="panel greeting-panel" aria-labelledby="greeting-title">
      <p className="eyebrow">Знакомство</p>
      <h2 id="greeting-title">Давайте познакомимся</h2>
      <p>
        Представьтесь: назовите свой номер
        {seat !== null ? ` — №${seat}` : ''}
        {nick ? `, ${nick}` : ''}, и расскажите пару слов о себе.
      </p>
      <p className="hint">
        Когда все представятся, ведущий начнёт первую ночь. Пока просто слушайте других
        игроков.
      </p>
    </section>
  );
}
