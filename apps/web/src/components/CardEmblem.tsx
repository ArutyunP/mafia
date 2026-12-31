/** Общая эмблема рубашки карты. Не зависит от роли игрока. */
export function CardEmblem() {
  return (
    <svg className="card-emblem" viewBox="0 0 120 120" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M60 5 115 60 60 115 5 60Z M60 15 105 60 60 105 15 60Z" />
        <circle cx="60" cy="60" r="31" />
        <path d="M32 77h56M39 77V52l9-7 9 7v25m0 0V42l10-9 10 9v35m0-20 7 5v15M45 56v8m6-8v8m13-18v9m7-9v9m-7 7v8m7-8v8" />
      </g>
    </svg>
  );
}
