import { roleLabel, type Role } from '@mafia/core';
import type { CardViewRepository } from '../db/card-view-repo.js';
import type { GameRepository, GamePlayerRow, GameRow } from '../db/game-repo.js';
import { ServerError } from '../errors.js';
import type {
  CardRequestPayload,
  CardViewMode,
  CardViewsPayload,
  PlayerCardState,
} from '../protocol.js';

/** Максимум показов карты за партию: первый и два повтора по разрешению. */
export const CARD_VIEW_LIMIT = 3;
const MIN_HOLD_MS = 800;

export type CardEvent =
  | { type: 'request'; code: string; request: CardRequestPayload }
  | { type: 'views'; code: string; views: CardViewsPayload }
  | { type: 'granted'; code: string; playerId: string; role: Role; roleName: string }
  | { type: 'denied'; code: string; playerId: string };

export type CardListener = (event: CardEvent) => void;

export interface CardServiceOptions {
  gameRepo: GameRepository;
  cardViewRepo: CardViewRepository;
  cardRequestCooldownMs: number;
  now?: () => number;
}

function cardKey(gameId: string, playerId: string): string {
  return `${gameId}:${playerId}`;
}

/**
 * Просмотры карты и разрешения ведущего (§4.5 P-3, §4.7 S-6).
 * Все правила — на сервере; клиент только отображает результат.
 */
export class CardService {
  private readonly now: () => number;
  private readonly grants = new Map<string, number>();
  private readonly pending = new Set<string>();
  private readonly lastRequestAt = new Map<string, number>();
  private readonly listeners = new Set<CardListener>();

  constructor(private readonly options: CardServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  onEvent(listener: CardListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Фиксирует показ карты; первый показ бесплатный, остальные — по разрешению. */
  reveal(
    roomId: string,
    code: string,
    playerId: string,
    holdMs: number,
  ): { mode: CardViewMode; views: number; limit: number } {
    if (!Number.isInteger(holdMs) || holdMs < MIN_HOLD_MS) {
      throw new ServerError(
        'E_STATE_INVALID',
        `Карта открывается удержанием не меньше ${MIN_HOLD_MS} мс`,
      );
    }
    const game = this.requireRunning(roomId);
    this.requireGamePlayer(game.id, playerId);
    const rows = this.options.cardViewRepo.listForPlayer(game.id, playerId);
    if (rows.length >= CARD_VIEW_LIMIT) {
      throw new ServerError(
        'E_CARD_LIMIT_REACHED',
        `Лимит показов карты исчерпан: ${CARD_VIEW_LIMIT} за партию`,
      );
    }
    const mode: CardViewMode = rows.length === 0 ? 'first' : 'repeat';
    if (mode === 'repeat') {
      const key = cardKey(game.id, playerId);
      const available = this.grants.get(key) ?? 0;
      if (available <= 0) {
        throw new ServerError(
          'E_FORBIDDEN',
          'Повторный просмотр не разрешён ведущим',
        );
      }
      if (available === 1) {
        this.grants.delete(key);
      } else {
        this.grants.set(key, available - 1);
      }
    }

    this.options.cardViewRepo.create({
      gameId: game.id,
      playerId,
      viewedAt: this.now(),
      mode,
    });
    this.emit({ type: 'views', code, views: this.viewsForGame(game) });
    return { mode, views: rows.length + 1, limit: CARD_VIEW_LIMIT };
  }

  /** Игрок просит показать карту ещё раз; сервер уведомляет ведущего. */
  requestRepeat(
    roomId: string,
    code: string,
    playerId: string,
  ): { status: 'pending' | 'granted'; retryAfterMs: number } {
    const game = this.requireRunning(roomId);
    const gamePlayer = this.requireGamePlayer(game.id, playerId);
    const key = cardKey(game.id, playerId);
    const rows = this.options.cardViewRepo.listForPlayer(game.id, playerId);

    if (rows.length === 0) {
      throw new ServerError('E_STATE_INVALID', 'Сначала откройте карту удержанием');
    }
    if (rows.length >= CARD_VIEW_LIMIT) {
      throw new ServerError(
        'E_CARD_LIMIT_REACHED',
        `Лимит показов карты исчерпан: ${CARD_VIEW_LIMIT} за партию`,
      );
    }
    if (this.pending.has(key)) {
      return { status: 'pending', retryAfterMs: 0 };
    }
    if ((this.grants.get(key) ?? 0) > 0) {
      return { status: 'granted', retryAfterMs: 0 };
    }

    const now = this.now();
    const last = this.lastRequestAt.get(key);
    if (last !== undefined && now - last < this.options.cardRequestCooldownMs) {
      const waitMs = this.options.cardRequestCooldownMs - (now - last);
      throw new ServerError(
        'E_RATE_LIMIT',
        `Повторный запрос возможен через ${Math.ceil(waitMs / 1000)} с`,
      );
    }

    this.lastRequestAt.set(key, now);
    this.pending.add(key);
    this.emit({
      type: 'request',
      code,
      request: {
        playerId,
        seat: gamePlayer.seat,
        nick: gamePlayer.nick_snapshot,
        views: rows.length,
        requestedAt: now,
      },
    });
    this.emit({ type: 'views', code, views: this.viewsForGame(game) });
    return { status: 'pending', retryAfterMs: 0 };
  }

  /** Ведущий разрешает один повторный показ; `role:repeat` уходит владельцу. */
  grant(roomId: string, code: string, playerId: string): CardViewsPayload {
    const game = this.requireRunning(roomId);
    const gamePlayer = this.requireGamePlayer(game.id, playerId);
    const key = cardKey(game.id, playerId);
    if (!this.pending.has(key)) {
      throw new ServerError('E_STATE_INVALID', 'Игрок не запрашивал повтор карты');
    }
    this.pending.delete(key);
    this.grants.set(key, (this.grants.get(key) ?? 0) + 1);
    this.emit({
      type: 'granted',
      code,
      playerId,
      role: gamePlayer.role,
      roleName: roleLabel(gamePlayer.role),
    });
    const views = this.viewsForGame(game);
    this.emit({ type: 'views', code, views });
    return views;
  }

  /** Ведущий отказывает: игрок видит «Ведущий не разрешил». */
  deny(roomId: string, code: string, playerId: string): CardViewsPayload {
    const game = this.requireRunning(roomId);
    this.requireGamePlayer(game.id, playerId);
    const key = cardKey(game.id, playerId);
    if (!this.pending.has(key)) {
      throw new ServerError('E_STATE_INVALID', 'Игрок не запрашивал повтор карты');
    }
    this.pending.delete(key);
    this.emit({ type: 'denied', code, playerId });
    const views = this.viewsForGame(game);
    this.emit({ type: 'views', code, views });
    return views;
  }

  /** Состояние карты для восстановления после перезагрузки. */
  stateFor(roomId: string, playerId: string): PlayerCardState | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const gamePlayer = this.options.gameRepo.findGamePlayer(game.id, playerId);
    if (!gamePlayer) {
      return null;
    }
    const key = cardKey(game.id, playerId);
    const views = this.options.cardViewRepo.listForPlayer(game.id, playerId).length;
    const granted = (this.grants.get(key) ?? 0) > 0;
    const pending = this.pending.has(key);
    const last = this.lastRequestAt.get(key);
    const retryAfterMs =
      last === undefined
        ? 0
        : Math.max(0, this.options.cardRequestCooldownMs - (this.now() - last));
    return {
      views,
      limit: CARD_VIEW_LIMIT,
      granted,
      pending,
      canRequest: views > 0 && views < CARD_VIEW_LIMIT && !pending && !granted && retryAfterMs === 0,
      retryAfterMs,
    };
  }

  /** Счётчик просмотров для пульта ведущего. */
  viewsForHost(roomId: string): CardViewsPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.viewsForGame(game);
  }

  private viewsForGame(game: GameRow): CardViewsPayload {
    const entries = this.options.gameRepo.playersOf(game.id).map((player) => {
      const playerId = player.player_id ?? player.id;
      const key = cardKey(game.id, playerId);
      const rows = this.options.cardViewRepo.listForPlayer(game.id, playerId);
      const last = rows.at(-1);
      return {
        playerId,
        seat: player.seat,
        nick: player.nick_snapshot,
        views: rows.length,
        lastMode: last?.mode ?? null,
        lastViewedAt: last?.viewed_at ?? null,
        pendingRequest: this.pending.has(key),
      };
    });
    return { gameId: game.id, limit: CARD_VIEW_LIMIT, views: entries };
  }

  private requireRunning(roomId: string): GameRow {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    return game;
  }

  private requireGamePlayer(gameId: string, playerId: string): GamePlayerRow {
    const player = this.options.gameRepo.findGamePlayer(gameId, playerId);
    if (!player) {
      throw new ServerError('E_FORBIDDEN', 'Вы не участвуете в текущей партии');
    }
    return player;
  }

  private emit(event: CardEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
