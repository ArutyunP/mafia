import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

const ffmpeg = process.argv[2];
if (!ffmpeg) throw new Error('Передайте путь к FFmpeg');
const yamlText = readFileSync('media/phrases.yaml', 'utf8');
const data = parse(yamlText);
const manifest = JSON.parse(readFileSync('media/manifest.json', 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
function encode(input, base, filter, seconds) {
  for (const [ext, codec] of [['m4a', 'aac'], ['ogg', 'libopus']]) {
    run(['-i', input, ...(seconds ? ['-t', String(seconds)] : []), '-af', filter,
      '-ar', '48000', '-c:a', codec, '-b:a', '96k', base + '.' + ext]);
  }
  const primary = readFileSync(base + '.m4a');
  return { bytes: primary.length + readFileSync(base + '.ogg').length, hash: hash(primary) };
}
for (const id of ['P67', 'P68', 'P69', 'P70']) {
  const phrase = data.phrases[id];
  const wav = 'media/src/phrases/' + phrase.file + '.wav';
  const bytes = readFileSync(wav);
  const durationMs = Math.round(bytes.readUInt32LE(40) / bytes.readUInt16LE(32) / bytes.readUInt32LE(24) * 1000);
  const info = encode(wav, 'media/phrases/' + phrase.file, 'loudnorm=I=-16:TP=-1.5:LRA=11');
  manifest.phrases[id] = { text: phrase.text, file: 'phrases/' + phrase.file + '.m4a',
    ogg: 'phrases/' + phrase.file + '.ogg', durationMs, ...info };
}
for (const id of ['M10', 'M11', 'M12', 'M13', 'M14', 'M15', 'M16', 'M17']) {
  const spec = data.music[id];
  const level = spec.targetLufs ?? -21;
  const info = encode(spec.source, 'media/music/' + spec.file, `loudnorm=I=${level}:TP=-1.5:LRA=11`, spec.seconds);
  manifest.music[id] = { title: spec.title, loop: spec.loop, seconds: spec.seconds,
    file: 'music/' + spec.file + '.m4a', ogg: 'music/' + spec.file + '.ogg',
    durationMs: spec.seconds * 1000, ...info };
}
manifest.hash = hash(yamlText);
manifest.version = data.version + '.' + manifest.hash.slice(0, 8);
manifest.generatedAt = new Date().toISOString();
writeFileSync('media/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
