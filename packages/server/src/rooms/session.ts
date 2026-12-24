/** Сессия сокета: ведущий привязан к комнате, игрок — к своему месту. */
export type Session =
  | { kind: 'host'; roomId: string; code: string }
  | { kind: 'player'; roomId: string; code: string; playerId: string };
