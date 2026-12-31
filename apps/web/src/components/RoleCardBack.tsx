import { CardEmblem } from './CardEmblem';

/** Общая рубашка. Единственные переменные данные — номер и ник игрока. */
export function RoleCardBack({ seat, nick }: { seat: number; nick: string }) {
  return (
    <>
      <span className="card-back-heading" aria-hidden="true">Игра «Мафия»</span>
      <CardEmblem />
      <span className="card-back-player" aria-hidden="true">
        <span>Игрок №{seat}</span>
        <strong>{nick}</strong>
      </span>
    </>
  );
}
