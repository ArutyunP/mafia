import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { parse } from 'yaml';
import { fileMusicArgs, musicLoudnessFilter } from '../audio/file-music.mjs';

const ffmpeg = process.argv[2];
if (!ffmpeg) throw new Error('Pass the FFmpeg executable path');
const yaml = readFileSync('media/phrases.yaml', 'utf8');
const data = parse(yaml);
const manifest = JSON.parse(readFileSync('media/manifest.json', 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const tempRoot = resolve('tools/audio-deps');
mkdirSync(tempRoot, { recursive: true });
const temp = mkdtempSync(join(tempRoot, 'mafia-music-'));
try {
  for (const id of ['M10', 'M11', 'M12', 'M13', 'M14', 'M16', 'M17', 'M18', 'M19']) {
    const spec = data.music[id];
    const wav = join(temp, id + '.wav');
    run([...fileMusicArgs(spec, spec.source), '-ar', '48000', '-ac', '2', wav]);
    const base = 'media/music/' + spec.file;
    const filter = musicLoudnessFilter(spec);
    for (const [ext, codec] of [['m4a', 'aac'], ['ogg', 'libopus']]) {
      run(['-i', wav, '-af', filter, '-ar', '48000', '-ac', '2', '-c:a', codec, '-b:a', '96k', base + '.' + ext]);
    }
    const primary = readFileSync(base + '.m4a');
    manifest.music[id] = { title: spec.title, loop: spec.loop, seconds: spec.seconds,
      file: 'music/' + spec.file + '.m4a', ogg: 'music/' + spec.file + '.ogg',
      durationMs: spec.seconds * 1000, bytes: primary.length + readFileSync(base + '.ogg').length, hash: hash(primary) };
  }
  manifest.hash = hash(yaml);
  manifest.version = data.version + '.' + manifest.hash.slice(0, 8);
  manifest.generatedAt = new Date().toISOString();
  writeFileSync('media/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
} finally {
  if (dirname(resolve(temp)) === tempRoot && basename(temp).startsWith('mafia-music-')) {
    rmSync(temp, { recursive: true, force: true });
  }
}
