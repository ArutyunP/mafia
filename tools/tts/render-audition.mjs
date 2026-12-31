import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ffmpeg = process.argv[2];
if (!ffmpeg) throw new Error('Pass the FFmpeg executable path');
const manifest = JSON.parse(readFileSync('media/manifest.json', 'utf8'));
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const music = (id) => 'media/' + manifest.music[id].file;
const voice = (id) => 'media/' + manifest.phrases[id].file;
const duration = (id) => manifest.phrases[id].durationMs / 1000;

// Match the application's 150 ms attack, -12 dB duck and 500 ms release.
function envelope(windows) {
  return windows.map(([start, end]) => {
    const attack = Math.max(0, start - 0.15);
    return `if(lt(t,${attack}),1,if(lt(t,${start}),1-0.75*(t-${attack})/${start - attack},if(lt(t,${end}),0.25,if(lt(t,${end + 0.5}),0.25+0.75*(t-${end})/0.5,1))))`;
  }).join('*');
}
const nightWindows = [[0.3, 0.3 + duration('P67')], [0.3 + duration('P67') + 6, 0.3 + duration('P67') + 6 + duration('P06')]];
run(['-ss', '9', '-t', '5', '-i', music('M14'), '-t', '13', '-i', music('M10'),
  '-i', voice('P67'), '-i', voice('P06'), '-filter_complex',
  `[0:a][1:a]acrossfade=d=1.2:c1=tri:c2=tri[bed];[bed]volume='0.55*${envelope(nightWindows)}':eval=frame[duck];[2:a]adelay=300:all=1[v1];[3:a]adelay=${Math.round(nightWindows[1][0] * 1000)}:all=1[v2];[duck][v1][v2]amix=inputs=3:normalize=0,alimiter=limit=0.95[out]`,
  '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '192k', 'design/audio-previews/10-night-transition.mp3']);

const dayWindows = [[0.3, 0.3 + duration('P11')]];
run(['-t', '6', '-i', music('M16'), '-t', '6', '-i', music('M17'), '-i', voice('P11'),
  '-filter_complex', `[0:a][1:a]acrossfade=d=1:c1=tri:c2=tri[bed];[bed]volume='0.55*${envelope(dayWindows)}':eval=frame[duck];[2:a]adelay=300:all=1[v];[duck][v]amix=inputs=2:normalize=0,highpass=f=180,lowpass=f=6500,alimiter=limit=0.95[out]`,
  '-map', '[out]', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', 'design/audio-previews/11-quiet-phone-preview.mp3']);
