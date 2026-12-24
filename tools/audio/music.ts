/**
 * Процедурная музыка для медиапакета (§4.6.4).
 *
 * Треки синтезируются локально, без внешних сэмплов и лицензионных отчислений.
 * Частоты привязаны к сетке длительности петли, поэтому шов петли бесшумный.
 * Файлы генерируются один раз при сборке медиапакета; в рантайме только
 * воспроизведение.
 */

export interface MusicSpec {
  id: string;
  title: string;
  file: string;
  generator: 'night' | 'alarm' | 'final';
  seconds: number;
}

export interface MusicRender {
  spec: MusicSpec;
  sampleRate: number;
  /** Левый и правый каналы. */
  channels: [Float32Array, Float32Array];
}

const SAMPLE_RATE = 48_000;

/** Частота, укладывающая целое число периодов в длительность петли. */
function loopFreq(freq: number, seconds: number): number {
  const periods = Math.max(1, Math.round(freq * seconds));
  return periods / seconds;
}

function envelopeAttack(t: number, attack: number): number {
  return Math.min(1, t / attack);
}

/** Ночь: низкий минорный дрон с медленной пульсацией и редкими колоколами. */
function renderNight(seconds: number): [Float32Array, Float32Array] {
  const size = Math.round(seconds * SAMPLE_RATE);
  const left = new Float32Array(size);
  const right = new Float32Array(size);
  const notes = [55, 82.5, 110, 130.81, 164.81];
  const weights = [0.5, 0.28, 0.3, 0.16, 0.1];
  const detune = 0.11;
  const lfoFreq = loopFreq(1 / seconds, seconds); // ровно один цикл на петлю

  for (let i = 0; i < size; i += 1) {
    const t = i / SAMPLE_RATE;
    const lfo = 0.78 + 0.22 * Math.sin(2 * Math.PI * lfoFreq * t);
    let sampleL = 0;
    let sampleR = 0;
    for (let n = 0; n < notes.length; n += 1) {
      const base = loopFreq(notes[n], seconds);
      const w = weights[n];
      const phase = 2 * Math.PI * base * t;
      const phaseDet = 2 * Math.PI * loopFreq(notes[n] + detune, seconds) * t;
      sampleL += w * (Math.sin(phase) * 0.6 + Math.sin(phaseDet) * 0.4);
      sampleR += w * (Math.sin(phase + 0.35) * 0.4 + Math.sin(phaseDet + 0.5) * 0.6);
    }
    left[i] = sampleL * lfo * 0.32;
    right[i] = sampleR * lfo * 0.32;
  }

  // Редкие колоколы: 3 ноты с затуханием, не задевают шов петли.
  const bells = [
    { at: 3, freq: 440, gain: 0.12 },
    { at: 12, freq: 329.63, gain: 0.1 },
    { at: 21, freq: 554.37, gain: 0.09 },
  ];
  for (const bell of bells) {
    const start = Math.round(bell.at * SAMPLE_RATE);
    const length = Math.round(6 * SAMPLE_RATE);
    for (let i = 0; i < length && start + i < size; i += 1) {
      const t = i / SAMPLE_RATE;
      const env = Math.exp(-t * 1.35) * envelopeAttack(t, 0.01);
      const value = Math.sin(2 * Math.PI * bell.freq * t) * env * bell.gain;
      left[start + i] += value;
      right[start + i] += value * 0.9;
    }
  }
  return [left, right];
}

/** Тревога: пульс сердца и тритоновый дрон. */
function renderAlarm(seconds: number): [Float32Array, Float32Array] {
  const size = Math.round(seconds * SAMPLE_RATE);
  const left = new Float32Array(size);
  const right = new Float32Array(size);
  const droneNotes = [55, 77.78, 110];

  for (let i = 0; i < size; i += 1) {
    const t = i / SAMPLE_RATE;
    let value = 0;
    for (const note of droneNotes) {
      const f = loopFreq(note, seconds);
      value += Math.sin(2 * Math.PI * f * t) * 0.16;
    }
    const sweep = 0.5 + 0.5 * Math.sin(2 * Math.PI * loopFreq(4 / seconds, seconds) * t);
    left[i] = value * sweep;
    right[i] = value * (1 - sweep * 0.35);
  }

  // Удары: 24 удара по 1 с (24 с петля), двойной «тук-тук».
  const beat = seconds / 24;
  for (let b = 0; b < 24; b += 1) {
    for (const [offset, gain] of [
      [0, 0.5],
      [0.22, 0.3],
    ] as const) {
      const start = Math.round((b * beat + offset) * SAMPLE_RATE);
      const length = Math.round(0.35 * SAMPLE_RATE);
      for (let i = 0; i < length && start + i < size; i += 1) {
        const t = i / SAMPLE_RATE;
        const env = Math.exp(-t * 14) * envelopeAttack(t, 0.004);
        const value = (Math.sin(2 * Math.PI * 58 * t) + Math.sin(2 * Math.PI * 116 * t) * 0.4) * env * gain;
        left[start + i] += value;
        right[start + i] += value;
      }
    }
  }
  return [left, right];
}

/** Финал: тёплый мажорный аккорд с подъёмом и затуханием (без петли). */
function renderFinal(seconds: number): [Float32Array, Float32Array] {
  const size = Math.round(seconds * SAMPLE_RATE);
  const left = new Float32Array(size);
  const right = new Float32Array(size);
  const notes = [110, 164.81, 220, 277.18, 329.63];

  for (let i = 0; i < size; i += 1) {
    const t = i / SAMPLE_RATE;
    const swell = Math.min(1, t / 6) * (t > seconds - 5 ? Math.max(0, (seconds - t) / 5) : 1);
    let value = 0;
    for (let n = 0; n < notes.length; n += 1) {
      const f = notes[n];
      const vibrato = 1 + 0.0015 * Math.sin(2 * Math.PI * 0.3 * t + n);
      value += Math.sin(2 * Math.PI * f * vibrato * t) * (0.16 - n * 0.02);
    }
    left[i] = value * swell;
    right[i] = value * swell * 0.92;
  }
  return [left, right];
}

export function renderMusic(spec: MusicSpec): MusicRender {
  let channels: [Float32Array, Float32Array];
  switch (spec.generator) {
    case 'night':
      channels = renderNight(spec.seconds);
      break;
    case 'alarm':
      channels = renderAlarm(spec.seconds);
      break;
    case 'final':
      channels = renderFinal(spec.seconds);
      break;
  }
  // Ограничитель от клиппинга: нормализацию громкости делает ffmpeg.
  let peak = 0;
  for (const channel of channels) {
    for (const value of channel) {
      peak = Math.max(peak, Math.abs(value));
    }
  }
  if (peak > 0.98) {
    const k = 0.98 / peak;
    for (const channel of channels) {
      for (let i = 0; i < channel.length; i += 1) {
        channel[i] *= k;
      }
    }
  }
  return { spec, sampleRate: SAMPLE_RATE, channels };
}

/** WAV 48 кГц / 16 бит / стерео (§4.6.5). */
export function encodeWav(render: MusicRender): Buffer {
  const { channels, sampleRate } = render;
  const frames = channels[0].length;
  const dataSize = frames * 2 * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (const channel of channels) {
      const value = Math.max(-1, Math.min(1, channel[i]));
      buffer.writeInt16LE(Math.round(value * 32767), offset);
      offset += 2;
    }
  }
  return buffer;
}
