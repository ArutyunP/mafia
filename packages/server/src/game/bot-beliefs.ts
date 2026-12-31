import type { GamePlayer, GameState } from '@mafia/core';

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));
const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

/** Проверки, перечисленные в публичном отчёте, включая несколько мест за реплику. */
export function publicSheriffReports(payload: Record<string, unknown>): { target: number; mafia: boolean }[] {
  const ids = Array.isArray(payload.phraseIds) ? payload.phraseIds : [];
  const reports: { target: number; mafia: boolean }[] = [];
  for (let i = 0; i + 2 < ids.length; i++) {
    if (!['P26', 'P35', 'P47', 'P48'].includes(String(ids[i]))) continue;
    const match = /^n(\d+)$/.exec(String(ids[i + 1]));
    const verdict = ids[i + 2];
    if (match && ['P27', 'P28', 'P49', 'P50'].includes(String(verdict))) {
      reports.push({ target: Number(match[1]), mafia: verdict === 'P27' || verdict === 'P49' });
      i += 2;
    }
  }
  if (!reports.length && typeof payload.targetSeat === 'number' &&
    (payload.kind === 'sheriff_found_mafia' || payload.kind === 'sheriff_found_civilian')) {
    reports.push({ target: payload.targetSeat, mafia: payload.kind === 'sheriff_found_mafia' });
  }
  return reports;
}

/**
 * Оценки строятся по публичному журналу и сведениям самого наблюдателя.
 * Роли остальных игроков из состояния не читаются.
 */
function computeBeliefs(state: GameState, observer?: GamePlayer): Map<number, number> {
  const count = state.players.length;
  const prior = clamp(state.composition.mafia / Math.max(1, count), 0.01, 0.99);
  const initial = Math.log(prior / (1 - prior));
  const evidence = new Map(state.players.map((player) => [player.seat, initial]));
  const known = new Map<number, boolean>();
  const add = (seat: unknown, weight: number): void => {
    if (typeof seat === 'number' && evidence.has(seat)) {
      evidence.set(seat, evidence.get(seat)! + weight);
    }
  };
  const claims = new Set<number>();
  const claimAt = new Map<number, number>();
  for (const event of state.log) {
    if (event.visibility !== 'all') continue;
    const p = event.payload;
    if (event.type === 'player_eliminated' && typeof p.seat === 'number') {
      if (p.role === 'mafia' || p.role === 'don') known.set(p.seat, true);
      if (p.role === 'civilian' || p.role === 'sheriff' || p.role === 'doctor') known.set(p.seat, false);
    }
    if (event.type === 'player_speech' &&
      (p.kind === 'sheriff_reveal' || p.kind === 'sheriff_found_mafia' || p.kind === 'sheriff_found_civilian')) {
      if (typeof p.seat === 'number') {
        claims.add(p.seat);
        if (!claimAt.has(p.seat)) claimAt.set(p.seat, event.seq);
      }
    }
  }
  // Сначала собираем публично раскрытые роли, затем оцениваем действия против них.
  const pressureOnClaimants = new Map<number, number>();
  const notePressure = (actor: unknown, target: unknown, seq: number): void => {
    if (typeof actor !== 'number' || typeof target !== 'number' || actor === target ||
      (claimAt.get(target) ?? Infinity) >= seq || known.get(target) === true) return;
    pressureOnClaimants.set(actor, Math.min(0.9, (pressureOnClaimants.get(actor) ?? 0) + 0.2 / Math.max(1, claims.size)));
  };
  for (const event of state.log) {
    if (event.visibility !== 'all') continue;
    const p = event.payload;
    if (event.type === 'nomination_cast' && Array.isArray(p.targetSeats)) {
      for (const target of p.targetSeats) {
        notePressure(p.actorSeat, target, event.seq);
        if (typeof target === 'number' && known.has(target)) {
          add(p.actorSeat, known.get(target) ? -0.55 : 0.35);
        }
      }
    }
    if (event.type !== 'player_speech') continue;
    // Обвинения ботов и фразы чата комнаты (Д-9): «я думаю, что мафия — игрок N».
    const accuses =
      p.kind === 'accuse_suspicious' || p.kind === 'chat_accuse' || p.kind === 'greeting_suspicion';
    if (accuses) notePressure(p.seat, p.targetSeat, event.seq);
    if (accuses && typeof p.targetSeat === 'number' && known.has(p.targetSeat)) {
      add(p.seat, known.get(p.targetSeat) ? -0.3 : 0.2);
    }
    // Поддержка или защита игрока (в том числе фразами чата) — слабый сигнал.
    const supports =
      p.kind === 'chat_support' ||
      p.kind === 'defend_ally' ||
      p.kind === 'support_sheriff' ||
      p.kind === 'support_doctor' ||
      p.kind === 'chat_defend';
    const supportTarget = p.kind === 'chat_defend' ? p.seat : p.targetSeat;
    if (
      supports &&
      typeof p.seat === 'number' &&
      typeof supportTarget === 'number' &&
      supportTarget !== p.seat &&
      known.has(supportTarget)
    ) {
      add(p.seat, known.get(supportTarget) ? -0.15 : 0.15);
    }
  }
  for (const [seat, weight] of pressureOnClaimants) add(seat, weight);
  if (observer) {
    known.set(observer.seat, observer.role === 'mafia' || observer.role === 'don');
    for (const event of state.log) {
      if (event.visibility !== `player:${observer.id}` || event.type !== 'check_result') continue;
      const { targetSeat, answer } = event.payload;
      if (typeof targetSeat !== 'number') continue;
      if (answer === 'mafia') known.set(targetSeat, true);
      if (answer === 'civilian') known.set(targetSeat, false);
    }
    if (observer.role === 'mafia' || observer.role === 'don') {
      for (const player of state.players) {
        known.set(player.seat, player.role === 'mafia' || player.role === 'don');
      }
    }
  }
  // Противоречие с уже открытой ролью снижает доверие к заявителю.
  // Повтор одной проверки не должен накапливать свидетельства.
  const reports = new Map<string, { seat: number; target: number; mafia: boolean; conflict: boolean }>();
  for (const event of state.log) {
    if (event.visibility !== 'all' || event.type !== 'player_speech') continue;
    const { seat } = event.payload;
    if (typeof seat !== 'number' || !claims.has(seat)) continue;
    for (const { target, mafia } of publicSheriffReports(event.payload)) {
      const key = `${seat}:${target}`;
      const previous = reports.get(key);
      reports.set(key, { seat, target, mafia, conflict: !!previous && (previous.conflict || previous.mafia !== mafia) });
    }
  }
  for (const report of reports.values()) {
    if (report.conflict || (known.has(report.target) && known.get(report.target) !== report.mafia)) {
      add(report.seat, 1.8);
    }
  }
  // Заявления о проверках имеют вес, зависящий от доверия к заявителю.
  for (const { seat, target, mafia, conflict } of reports.values()) {
    if (conflict || !claims.has(seat)) continue;
    const competing = Math.max(0, claims.size - 1);
    const claimantRisk = known.has(seat) ? (known.get(seat) ? 1 : 0) : sigmoid(evidence.get(seat) ?? initial);
    const firstClaimant = claims.values().next().value;
    const counterclaim = competing > 0 && seat !== firstClaimant ? 0.55 : 1;
    const credibility = clamp((1 - claimantRisk) * counterclaim / (1 + competing * 0.65), 0.05, 0.95);
    add(target, (mafia ? 1 : -1) * credibility * 3.2);
  }
  // Профили различаются чувствительностью к косвенным признакам.
  const sensitivity = observer?.botProfile === 'novice' ? 0.8 : observer?.botProfile === 'analyst' ? 1.15 : 1;
  return new Map([...evidence].map(([seat, score]) => [
    seat, known.has(seat) ? (known.get(seat) ? 1 : 0) : sigmoid(clamp(initial + (score - initial) * sensitivity, -5, 5)),
  ]));
}

const cache = new WeakMap<GameState, { key: string; values: Map<string, Map<number, number>> }>();

export function mafiaBeliefs(state: GameState, observer?: GamePlayer): Map<number, number> {
  const key = `${state.seq}:${state.log.length}:${state.round}`;
  let entry = cache.get(state);
  if (!entry || entry.key !== key) {
    entry = { key, values: new Map() };
    cache.set(state, entry);
  }
  const id = observer?.id ?? '';
  let result = entry.values.get(id);
  if (!result) {
    result = computeBeliefs(state, observer);
    entry.values.set(id, result);
  }
  return new Map(result);
}

/** Оценки в шкале подозрения для существующих способов выбора цели. */
export function beliefScores(state: GameState, observer?: GamePlayer): Map<number, number> {
  return new Map([...mafiaBeliefs(state, observer)].map(([seat, probability]) => {
    const p = clamp(probability, 0.001, 0.999);
    return [seat, Math.log(p / (1 - p))];
  }));
}
