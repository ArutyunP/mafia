/**
 * Сборка медиапакета (§4.6.6).
 *
 * Шаги: текст из `media/phrases.yaml` → WAV через Silero (локально, CPU) →
 * нормализация и конвертация в OGG/Opus + M4A/AAC → `media/manifest.json`.
 * Повторный запуск перезаписывает файлы; версия пакета — хеш манифеста текстов.
 *
 * Запуск: `node tools/tts/generate.ts [--check] [--only=P01,n01]`
 * Python-окружение: переменная `TTS_PYTHON` или `C:\AI\.tools\tts-venv\Scripts\python.exe`.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import ffmpegPath from 'ffmpeg-static';
import { encodeWav, renderMusic, type MusicSpec } from '../audio/music.ts';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const MEDIA = join(ROOT, 'media');
const SRC = join(MEDIA, 'src');
const MANIFEST_PATH = join(MEDIA, 'manifest.json');

interface PhraseEntry {
  id: string;
  text: string;
  file: string;
}

interface PhrasesFile {
  version: number;
  voice: {
    engine: string;
    language: string;
    model: string;
    speaker: string;
    sample_rate: number;
    target_lufs: number;
    true_peak_db: number;
  };
  phrases: Record<string, PhraseEntry>;
  numbers: Record<string, string>;
  music: Record<string, MusicSpec>;
}

interface ManifestEntry {
  file: string;
  ogg: string;
  durationMs: number;
  bytes: number;
  hash: string;
}

interface Manifest {
  version: string;
  hash: string;
  generatedAt: string;
  engine: {
    name: string;
    model: string;
    speaker: string;
    sampleRate: number;
    targetLufs: number;
    truePeakDb: number;
  };
  phrases: Record<string, ManifestEntry & { text: string }>;
  numbers: Record<string, ManifestEntry & { text: string }>;
  music: Record<string, ManifestEntry & { title: string; loop: boolean; seconds: number }>;
}

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const onlyArg = process.argv.find((arg) => arg.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').filter(Boolean)) : null;

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

function pythonPath(): string {
  const fromEnv = process.env.TTS_PYTHON;
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }
  if (process.platform === 'win32') {
    const local = 'C:\\AI\\.tools\\tts-venv\\Scripts\\python.exe';
    if (existsSync(local)) {
      return local;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function ffmpeg(argsList: string[]): void {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static не установлен: выполните pnpm rebuild ffmpeg-static');
  }
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...argsList], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

function wavDurationMs(path: string): number {
  const buffer = readFileSync(path);
  const sampleRate = buffer.readUInt32LE(24);
  const bytesPerFrame = buffer.readUInt16LE(32);
  const dataSize = buffer.readUInt32LE(40);
  return Math.round((dataSize / bytesPerFrame / sampleRate) * 1000);
}

function encodeVoice(wavPath: string, outBase: string, targetLufs: number, truePeak: number, channels: number): void {
  const loudnorm = `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11`;
  const common = ['-ar', '48000', '-ac', String(channels)];
  ffmpeg(['-i', wavPath, '-af', loudnorm, '-c:a', 'libopus', '-b:a', '96k', ...common, `${outBase}.ogg`]);
  ffmpeg(['-i', wavPath, '-af', loudnorm, '-c:a', 'aac', '-b:a', '96k', ...common, `${outBase}.m4a`]);
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function synthGroup(
  python: string,
  voice: PhrasesFile['voice'],
  outDir: string,
  items: Array<{ id: string; text: string; out: string }>,
): Map<string, number> {
  const jobPath = join(SRC, `job-${Date.now()}.json`);
  writeFileSync(
    jobPath,
    JSON.stringify(
      {
        model: voice.model,
        speaker: voice.speaker,
        sample_rate: voice.sample_rate,
        out_dir: outDir,
        items,
      },
      null,
      2,
    ),
    'utf8',
  );
  try {
    execFileSync(python, [join(ROOT, 'tools/tts/silero_synth.py'), jobPath], {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
  } finally {
    rmSync(jobPath, { force: true });
  }
  const durations = new Map<string, number>();
  for (const item of items) {
    const wav = join(outDir, item.out);
    if (!existsSync(wav)) {
      throw new Error(`Silero не создал файл ${wav}`);
    }
    durations.set(item.id, wavDurationMs(wav));
  }
  return durations;
}

function buildVoice(python: string, data: PhrasesFile): Manifest['phrases'] & Manifest['numbers'] {
  const phraseDir = join(SRC, 'phrases');
  const numberDir = join(SRC, 'numbers');
  mkdirSync(phraseDir, { recursive: true });
  mkdirSync(numberDir, { recursive: true });

  const phraseItems = Object.values(data.phrases)
    .filter((entry) => !only || only.has(entry.id))
    .map((entry) => ({ id: entry.id, text: entry.text, out: `${entry.file}.wav` }));
  const numberItems = Object.entries(data.numbers)
    .filter(([id]) => !only || only.has(id))
    .map(([id, text]) => ({ id, text, out: `${id}.wav` }));

  if (phraseItems.length > 0) {
    log(`Фразы: ${phraseItems.length}`);
    synthGroup(python, data.voice, phraseDir, phraseItems);
  }
  if (numberItems.length > 0) {
    log(`Числа: ${numberItems.length}`);
    synthGroup(python, data.voice, numberDir, numberItems);
  }

  const result = {} as Manifest['phrases'] & Manifest['numbers'];
  for (const entry of Object.values(data.phrases)) {
    if (only && !only.has(entry.id)) continue;
    const wav = join(phraseDir, `${entry.file}.wav`);
    const outBase = join(MEDIA, 'phrases', entry.file);
    mkdirSync(dirname(outBase), { recursive: true });
    encodeVoice(wav, outBase, data.voice.target_lufs, data.voice.true_peak_db, 1);
    result[entry.id] = {
      text: entry.text,
      file: `phrases/${entry.file}.m4a`,
      ogg: `phrases/${entry.file}.ogg`,
      durationMs: wavDurationMs(wav),
      bytes: readFileSync(`${outBase}.ogg`).length + readFileSync(`${outBase}.m4a`).length,
      hash: sha256(`${outBase}.m4a`),
    };
  }
  for (const [id, text] of Object.entries(data.numbers)) {
    if (only && !only.has(id)) continue;
    const wav = join(numberDir, `${id}.wav`);
    const outBase = join(MEDIA, 'numbers', id);
    mkdirSync(dirname(outBase), { recursive: true });
    encodeVoice(wav, outBase, data.voice.target_lufs, data.voice.true_peak_db, 1);
    result[id] = {
      text,
      file: `numbers/${id}.m4a`,
      ogg: `numbers/${id}.ogg`,
      durationMs: wavDurationMs(wav),
      bytes: readFileSync(`${outBase}.ogg`).length + readFileSync(`${outBase}.m4a`).length,
      hash: sha256(`${outBase}.m4a`),
    };
  }
  return result;
}

function buildMusic(data: PhrasesFile): Manifest['music'] {
  const srcDir = join(SRC, 'music');
  mkdirSync(srcDir, { recursive: true });
  const result = {} as Manifest['music'];
  for (const [id, raw] of Object.entries(data.music)) {
    const spec: MusicSpec = { id, ...raw };
    log(`Музыка ${spec.id} «${spec.title}»: ${spec.seconds} с`);
    const wav = join(srcDir, `${spec.file}.wav`);
    writeFileSync(wav, encodeWav(renderMusic(spec)));
    const outBase = join(MEDIA, 'music', spec.file);
    mkdirSync(dirname(outBase), { recursive: true });
    const loudnorm = 'loudnorm=I=-21:TP=-1.5:LRA=11';
    ffmpeg(['-i', wav, '-af', loudnorm, '-c:a', 'libopus', '-b:a', '96k', '-ar', '48000', '-ac', '2', `${outBase}.ogg`]);
    ffmpeg(['-i', wav, '-af', loudnorm, '-c:a', 'aac', '-b:a', '96k', '-ar', '48000', '-ac', '2', `${outBase}.m4a`]);
    result[spec.id] = {
      title: spec.title,
      loop: spec.generator !== 'final',
      seconds: spec.seconds,
      file: `music/${spec.file}.m4a`,
      ogg: `music/${spec.file}.ogg`,
      durationMs: wavDurationMs(wav),
      bytes: readFileSync(`${outBase}.ogg`).length + readFileSync(`${outBase}.m4a`).length,
      hash: sha256(`${outBase}.m4a`),
    };
  }
  return result;
}

function verifyManifest(manifest: Manifest): void {
  const problems: string[] = [];
  for (const group of [manifest.phrases, manifest.numbers, manifest.music]) {
    for (const [id, entry] of Object.entries(group)) {
      for (const file of [entry.file, entry.ogg]) {
        const path = join(MEDIA, file);
        if (!existsSync(path)) {
          problems.push(`${id}: нет файла ${file}`);
          continue;
        }
        if (file === entry.file && sha256(path) !== entry.hash) {
          problems.push(`${id}: хеш ${file} не совпадает с манифестом`);
        }
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(`Медиапакет неполный:\n  ${problems.join('\n  ')}`);
  }
}

function main(): void {
  const yamlText = readFileSync(join(MEDIA, 'phrases.yaml'), 'utf8');
  const data = parseYaml(yamlText) as PhrasesFile;
  const sourceHash = createHash('sha256').update(yamlText).digest('hex');

  const oldManifest: Manifest | null = existsSync(MANIFEST_PATH)
    ? (JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest)
    : null;
  const version = `${data.version}.${sourceHash.slice(0, 8)}`;

  if (checkOnly) {
    if (!oldManifest) {
      throw new Error('manifest.json отсутствует: сначала соберите медиапакет');
    }
    if (oldManifest.hash !== sourceHash) {
      throw new Error('manifest.json устарел: тексты phrases.yaml изменились, перегенерируйте пакет');
    }
    verifyManifest(oldManifest);
    log(`Медиапакет ${oldManifest.version} в порядке: ${Object.keys(oldManifest.phrases).length} фраз, ` +
      `${Object.keys(oldManifest.numbers).length} чисел, ${Object.keys(oldManifest.music).length} трека`);
    return;
  }

  mkdirSync(SRC, { recursive: true });
  const python = pythonPath();
  log(`Python: ${python}`);

  const voiceEntries = buildVoice(python, data);
  const musicEntries = buildMusic(data);

  const manifest: Manifest = {
    version,
    hash: sourceHash,
    generatedAt: new Date().toISOString(),
    engine: {
      name: data.voice.engine,
      model: data.voice.model,
      speaker: data.voice.speaker,
      sampleRate: data.voice.sample_rate,
      targetLufs: data.voice.target_lufs,
      truePeakDb: data.voice.true_peak_db,
    },
    phrases: {} as Manifest['phrases'],
    numbers: {} as Manifest['numbers'],
    music: musicEntries,
  };

  // При частичной перегенерации недостающие записи берутся из прошлого манифеста.
  for (const [id, entry] of Object.entries(data.phrases)) {
    const built = (voiceEntries as Record<string, ManifestEntry>)[id];
    if (built) {
      manifest.phrases[id] = { ...built, text: entry.text };
    } else if (oldManifest?.phrases[id]) {
      manifest.phrases[id] = oldManifest.phrases[id];
    }
  }
  for (const [id, text] of Object.entries(data.numbers)) {
    const built = (voiceEntries as Record<string, ManifestEntry>)[id];
    if (built) {
      manifest.numbers[id] = { ...built, text };
    } else if (oldManifest?.numbers[id]) {
      manifest.numbers[id] = oldManifest.numbers[id];
    }
  }

  const missing = Object.keys(data.phrases).filter((id) => !manifest.phrases[id] && (!only || only.has(id)));
  if (missing.length > 0) {
    throw new Error(`Нет записей для фраз: ${missing.join(', ')}`);
  }

  verifyManifest(manifest);
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const totalBytes = [
    ...Object.values(manifest.phrases),
    ...Object.values(manifest.numbers),
    ...Object.values(manifest.music),
  ].reduce((sum, entry) => sum + entry.bytes, 0);
  log(`Готово: ${manifest.version}, ${(totalBytes / 1024 / 1024).toFixed(2)} МБ`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
