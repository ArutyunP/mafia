import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkMedia, resetMediaCache } from '../src';
import { startTestServer, type TestServer } from './helpers';

const REPO_MEDIA = fileURLToPath(new URL('../../../media/', import.meta.url));

let server: TestServer | null = null;
const directories: string[] = [];

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mafia-media-'));
  directories.push(directory);
  return directory;
}

/** Копия манифеста без файлов: проверяем только логику поиска. */
function manifestCopy(directory: string): { path: string; manifest: Record<string, unknown> } {
  const path = join(directory, 'manifest.json');
  copyFileSync(join(REPO_MEDIA, 'manifest.json'), path);
  return { path, manifest: JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> };
}

afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  resetMediaCache();
});

describe('/health и медиапакет', () => {
  it('отдаёт status и media при собранном пакете', async () => {
    server = await startTestServer({ mediaDir: REPO_MEDIA });
    const response = await fetch(`${server.url}/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string;
      db: string;
      media: string;
      rooms: number;
    };
    expect(body).toEqual({ status: 'ok', db: 'ok', media: 'ok', rooms: 0 });
  });

  it('отвечает 503 и degraded, если манифеста нет', async () => {
    server = await startTestServer({ mediaDir: tempDirectory() });
    const response = await fetch(`${server.url}/health`);
    expect(response.status).toBe(503);
    const body = (await response.json()) as { status: string; media: string };
    expect(body.status).toBe('degraded');
    expect(body.media).toBe('missing');
  });

  it('считает пакет сломанным, если файл не совпал по размеру', () => {
    const directory = tempDirectory();
    const { path, manifest } = manifestCopy(directory);
    const phrases = manifest.phrases as Record<string, { file: string; ogg: string; bytes: number }>;
    const first = Object.values(phrases)[0]!;
    mkdirSync(join(directory, 'phrases'), { recursive: true });
    writeFileSync(join(directory, first.file), Buffer.alloc(first.bytes + 1));

    const check = checkMedia(directory);

    expect(check.status).toBe('missing');
    expect(check.broken).toBeGreaterThan(0);
    expect(readFileSync(path, 'utf8')).toContain('phrases');
  });
});
