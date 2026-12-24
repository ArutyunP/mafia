/** Скользящее окно: не более `limit` событий за `windowMs` на ключ. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  consume(key: string, limit: number, windowMs: number): boolean {
    const current = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => current - at < windowMs);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(current);
    this.hits.set(key, recent);
    return true;
  }

  /** Удаляет устаревшие записи, чтобы карта не росла бесконечно. */
  prune(maxAgeMs: number): void {
    const current = this.now();
    for (const [key, list] of this.hits) {
      const recent = list.filter((at) => current - at < maxAgeMs);
      if (recent.length === 0) {
        this.hits.delete(key);
      } else {
        this.hits.set(key, recent);
      }
    }
  }
}

/** Счётчик ошибок с блокировкой на время: 20 ошибок → блок 10 минут (S-2). */
export class FailureBlocker {
  private readonly failures = new Map<string, number>();
  private readonly blockedUntil = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly threshold = 20,
    private readonly blockMs = 10 * 60 * 1000,
  ) {}

  isBlocked(key: string): boolean {
    const until = this.blockedUntil.get(key);
    if (until === undefined) {
      return false;
    }
    if (this.now() < until) {
      return true;
    }
    this.blockedUntil.delete(key);
    this.failures.delete(key);
    return false;
  }

  /** Возвращает true, если после этой ошибки ключ заблокирован. */
  recordFailure(key: string): boolean {
    const count = (this.failures.get(key) ?? 0) + 1;
    if (count >= this.threshold) {
      this.failures.delete(key);
      this.blockedUntil.set(key, this.now() + this.blockMs);
      return true;
    }
    this.failures.set(key, count);
    return false;
  }

  reset(key: string): void {
    this.failures.delete(key);
  }
}
