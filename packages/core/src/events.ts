import type {
  CheckAnswer,
  DomainEvent,
  DomainEventType,
  GameState,
  Role,
  Visibility,
} from './types.js';

export interface EventDraft {
  type: DomainEventType;
  visibility: Visibility;
  payload: Record<string, unknown>;
}

export interface TeammateInfo {
  seat: number;
  nick: string;
  isDon: boolean;
}

export function publicEvent(type: DomainEventType, payload: Record<string, unknown>): EventDraft {
  return { type, visibility: 'all', payload };
}

export function hostEvent(type: DomainEventType, payload: Record<string, unknown>): EventDraft {
  return { type, visibility: 'host', payload };
}

export function playerEvent(
  playerId: string,
  type: DomainEventType,
  payload: Record<string, unknown>,
): EventDraft {
  return { type, visibility: `player:${playerId}`, payload };
}

/** Роль выдаётся ровно одному владельцу (М-1, AC-02). */
export function roleAssigned(playerId: string, role: Role, roleName: string): EventDraft {
  return playerEvent(playerId, 'role_assigned', { role, roleName });
}

/** Список своих — только живой мафии и дону (§4.1.9). */
export function teammates(playerId: string, team: TeammateInfo[]): EventDraft {
  return playerEvent(playerId, 'teammates', { teammates: team });
}

/** Результат проверки — только проверяющему (§4.1.4, Р-9/Р-10). */
export function checkResult(
  playerId: string,
  targetSeat: number,
  answer: CheckAnswer,
): EventDraft {
  return playerEvent(playerId, 'check_result', { targetSeat, answer });
}

export function phaseChanged(payload: Record<string, unknown>): EventDraft {
  return publicEvent('phase_changed', payload);
}

export function morningResult(killedSeat: number | null, healed: boolean): EventDraft {
  return publicEvent('morning_result', { killedSeat, healed });
}

export function voteResult(payload: Record<string, unknown>): EventDraft {
  return publicEvent('vote_result', payload);
}

export function playerEliminated(payload: Record<string, unknown>): EventDraft {
  return publicEvent('player_eliminated', payload);
}

export function gameFinished(payload: Record<string, unknown>): EventDraft {
  return publicEvent('game_finished', payload);
}

/** Дописывает событие в рабочий журнал и в список новых событий команды. */
export function emitEvent(state: GameState, out: DomainEvent[], draft: EventDraft): DomainEvent {
  state.seq += 1;
  const event: DomainEvent = {
    seq: state.seq,
    round: state.round,
    phase: state.phase,
    type: draft.type,
    visibility: draft.visibility,
    payload: draft.payload,
  };
  state.log.push(event);
  out.push(event);
  return event;
}

/** Видно ли событие конкретному игроку. */
export function isVisibleTo(event: DomainEvent, playerId: string): boolean {
  return event.visibility === 'all' || event.visibility === `player:${playerId}`;
}
