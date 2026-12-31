import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Проверка медиапакета для `/health` (§4.9): манифест читается, оба формата
 * каждой фразы/числа/трека на месте, а хеш основного файла совпадает с
 * манифестом. Результат кэшируется на минуту, чтобы healthcheck не хешировал
 * 25 МБ на каждый запрос.
 */

export type MediaStatus = 'ok' | 'missing';

export interface MediaCheck {
  status: MediaStatus;
  /** Сколько файлов манифеста не найдено или не совпало по хешу. */
  broken: number;
  /** Причина, если манифест не прочитался. */
  reason?: string;
}

interface MediaEntry {
  file?: unknown;
  ogg?: unknown;
  hash?: unknown;
}

interface MediaManifest {
  phrases?: Record<string, MediaEntry>;
  numbers?: Record<string, MediaEntry>;
  music?: Record<string, MediaEntry>;
}

const CACHE_TTL_MS = 60_000;

interface CachedCheck {
  mediaDir: string;
  manifestMtimeMs: number;
  checkedAt: number;
  result: MediaCheck;
}

let cached: CachedCheck | null = null;

function entriesOf(manifest: MediaManifest): MediaEntry[] {
  const groups = [manifest.phrases, manifest.numbers, manifest.music];
  const entries: MediaEntry[] = [];
  for (const group of groups) {
    if (!group) {
      continue;
    }
    for (const entry of Object.values(group)) {
      if (entry && typeof entry === 'object') {
        entries.push(entry);
      }
    }
  }
  return entries;
}

function checkOnce(mediaDir: string, manifestPath: string): MediaCheck {
  let manifest: MediaManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as MediaManifest;
  } catch {
    return { status: 'missing', broken: 0, reason: 'манифест не читается' };
  }

  let broken = 0;
  for (const entry of entriesOf(manifest)) {
    for (const key of ['file', 'ogg'] as const) {
      const name = entry[key];
      if (typeof name !== 'string') {
        continue;
      }
      try {
        if (!statSync(join(mediaDir, name)).isFile()) {
          broken += 1;
        }
      } catch {
        broken += 1;
      }
    }

    // `hash` в манифесте относится к основному (m4a) файлу.
    if (typeof entry.file === 'string' && typeof entry.hash === 'string') {
      try {
        const digest = createHash('sha256')
          .update(readFileSync(join(mediaDir, entry.file)))
          .digest('hex');
        if (digest !== entry.hash) {
          broken += 1;
        }
      } catch {
        // Отсутствие файла уже посчитано выше.
      }
    }
  }

  return broken === 0
    ? { status: 'ok', broken }
    : { status: 'missing', broken, reason: `файлов не совпало: ${broken}` };
}

/** `media:'ok'` — манифест и файлы на месте; результат кэшируется на минуту. */
export function checkMedia(mediaDir: string): MediaCheck {
  const manifestPath = join(mediaDir, 'manifest.json');
  let manifestMtimeMs: number;
  try {
    manifestMtimeMs = statSync(manifestPath).mtimeMs;
  } catch {
    return { status: 'missing', broken: 0, reason: 'манифеста нет' };
  }

  const now = Date.now();
  if (
    cached &&
    cached.mediaDir === mediaDir &&
    cached.manifestMtimeMs === manifestMtimeMs &&
    now - cached.checkedAt < CACHE_TTL_MS
  ) {
    return cached.result;
  }

  const result = checkOnce(mediaDir, manifestPath);
  cached = { mediaDir, manifestMtimeMs, checkedAt: now, result };
  return result;
}

/** Сброс кэша — нужен тестам, которые меняют каталог медиа. */
export function resetMediaCache(): void {
  cached = null;
}

interface DurationEntry {
  durationMs?: unknown;
}

interface DurationManifest {
  phrases?: Record<string, DurationEntry>;
  numbers?: Record<string, DurationEntry>;
}

let durationCache: { mediaDir: string; mtimeMs: number; durations: Map<string, number> } | null =
  null;

function loadDurations(mediaDir: string): Map<string, number> {
  const manifestPath = join(mediaDir, 'manifest.json');
  let mtimeMs: number;
  try {
    mtimeMs = statSync(manifestPath).mtimeMs;
  } catch {
    return new Map();
  }
  if (durationCache && durationCache.mediaDir === mediaDir && durationCache.mtimeMs === mtimeMs) {
    return durationCache.durations;
  }
  const durations = new Map<string, number>();
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DurationManifest;
    for (const group of [manifest.phrases, manifest.numbers]) {
      if (!group) {
        continue;
      }
      for (const [id, entry] of Object.entries(group)) {
        if (entry && typeof entry.durationMs === 'number' && entry.durationMs > 0) {
          durations.set(id, entry.durationMs);
        }
      }
    }
  } catch {
    // Битый манифест — длительности неизвестны, очередь работает без них.
  }
  durationCache = { mediaDir, mtimeMs, durations };
  return durations;
}

/** Пауза между файлами цепочки на клиенте (`playSequence`, gapMs 120). */
export const SPEECH_GAP_MS = 120;

/**
 * Длительность озвучки цепочки `phraseIds` по манифесту медиапакета, мс
 * (v0.16, Б-42): сумма длительностей фраз и пауз между ними. Неизвестные ID
 * пропускаются; пустой список — 0.
 */
export function phraseDurationMs(mediaDir: string, phraseIds: readonly string[]): number {
  if (phraseIds.length === 0) {
    return 0;
  }
  const durations = loadDurations(mediaDir);
  let total = 0;
  let known = 0;
  for (const id of phraseIds) {
    const duration = durations.get(id);
    if (duration !== undefined) {
      total += duration;
      known += 1;
    }
  }
  if (known === 0) {
    return 0;
  }
  return total + SPEECH_GAP_MS * Math.max(0, known - 1);
}
