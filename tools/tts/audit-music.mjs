import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ffmpeg = process.argv[2];
if (!ffmpeg) throw new Error('Pass the FFmpeg executable path');
const manifest = JSON.parse(readFileSync('media/manifest.json', 'utf8'));
const db = (value) => (20 * Math.log10(Math.max(value, 1e-9))).toFixed(1);
for (const id of ['M10', 'M11', 'M12', 'M13', 'M14', 'M16', 'M17', 'M18', 'M19']) {
  const entry = manifest.music[id];
  const pcm = execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'media/' + entry.file,
    '-f', 'f32le', '-ar', '48000', '-ac', '2', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 });
  const count = Math.floor(pcm.length / 4);
  let square = 0, peak = 0, edgeSquare = 0;
  const edge = 480 * 2;
  for (let i = 0; i < count; i++) {
    const sample = pcm.readFloatLE(i * 4);
    square += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
    if (i < edge || i >= count - edge) edgeSquare += sample * sample;
  }
  const jump = Math.max(...[0, 1].map((channel) =>
    Math.abs(pcm.readFloatLE(channel * 4) - pcm.readFloatLE((count - 2 + channel) * 4))));
  console.log(`${id} ${entry.title}: ${ (count / 96000).toFixed(3) }s RMS ${db(Math.sqrt(square / count))} dBFS, peak ${db(peak)} dBFS, edges ${db(Math.sqrt(edgeSquare / (2 * edge)))} dBFS, seam jump ${db(jump)} dBFS`);
}
