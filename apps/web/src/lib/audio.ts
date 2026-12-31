/**
 * Медиапакет и воспроизведение (§4.6).
 *
 * Все файлы лежат на своём сервере и предзагружаются в `AudioBuffer`; в рантайме
 * нет обращений к внешним сервисам. Звук разблокируется только явным жестом
 * пользователя («Включить звук»/«Тест звука»). При сворачивании вкладки музыка
 * и фразы останавливаются и сами не возобновляются.
 */

export interface MediaEntry {
  file: string;
  ogg: string;
  durationMs: number;
  text?: string;
  title?: string;
  loop?: boolean;
}

export interface MediaManifest {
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
  phrases: Record<string, MediaEntry>;
  numbers: Record<string, MediaEntry>;
  music: Record<string, MediaEntry>;
}

export interface AudioSnapshot {
  supported: boolean;
  /** Звук разрешён жестом пользователя. */
  unlocked: boolean;
  /** Манифест загружен и файлы декодированы. */
  ready: boolean;
  loading: boolean;
  /** 0…1 */
  progress: number;
  error: string | null;
  musicId: string | null;
  musicVolume: number;
  voiceVolume: number;
}

const MANIFEST_URL = '/media/manifest.json';
const MUSIC_KEY = 'mafia.audio.music';
const VOICE_KEY = 'mafia.audio.voice';

function readVolume(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) {
      return fallback;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  } catch {
    return fallback;
  }
}

function writeVolume(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Приватный режим — громкость просто не запомнится.
  }
}

/** Номер места → id файла числа (`n01`…`n20`). */
export function numberPhraseId(seat: number): string {
  return `n${String(seat).padStart(2, '0')}`;
}

export class AudioEngine {
  private manifest: MediaManifest | null = null;
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private musicSource: AudioBufferSourceNode | null = null;
  private musicNodeGain: GainNode | null = null;
  private musicRequest = 0;
  private pendingMusic: string | null = null;
  private voiceSources: AudioBufferSourceNode[] = [];
  private buffers = new Map<string, AudioBuffer>();
  private listeners = new Set<(state: AudioSnapshot) => void>();
  private visibilityBound = false;
  private preloadStarted = false;
  private snapshot: AudioSnapshot = {
    supported: typeof window !== 'undefined' && typeof window.AudioContext !== 'undefined',
    unlocked: false,
    ready: false,
    loading: false,
    progress: 0,
    error: null,
    musicId: null,
    musicVolume: readVolume(MUSIC_KEY, 0.55),
    voiceVolume: readVolume(VOICE_KEY, 1),
  };

  get state(): AudioSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (state: AudioSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<AudioSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private ensureContext(): AudioContext | null {
    if (!this.snapshot.supported) {
      return null;
    }
    if (!this.context) {
      const Ctor = window.AudioContext;
      this.context = new Ctor();
      this.master = this.context.createGain();
      this.musicGain = this.context.createGain();
      this.voiceGain = this.context.createGain();
      this.musicGain.gain.value = this.snapshot.musicVolume;
      this.voiceGain.gain.value = this.snapshot.voiceVolume;
      this.musicGain.connect(this.master);
      this.voiceGain.connect(this.master);
      this.master.connect(this.context.destination);
      this.bindVisibility();
    }
    return this.context;
  }

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === 'undefined') {
      return;
    }
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // §4.6.5: сворачивание останавливает музыку и фразы; возврат сам не играет.
        this.stopAll();
      }
    });
  }

  /** Явный жест: создаёт/возобновляет AudioContext и запускает предзагрузку. */
  async unlock(): Promise<void> {
    const context = this.ensureContext();
    if (!context) {
      this.emit({ error: 'Браузер не поддерживает Web Audio' });
      return;
    }
    try {
      await context.resume();
      this.emit({ unlocked: true, error: null });
    } catch {
      this.emit({ error: 'Не удалось включить звук — нажмите ещё раз' });
    }
    void this.preload();
  }

  /** Загрузка манифеста и декодирование всех файлов (прогресс — в лобби). */
  async preload(): Promise<void> {
    if (this.preloadStarted || !this.ensureContext()) {
      return;
    }
    this.preloadStarted = true;
    this.emit({ loading: true, progress: 0, error: null });
    try {
      const response = await fetch(MANIFEST_URL, { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error(`манифест недоступен (${response.status})`);
      }
      const manifest = (await response.json()) as MediaManifest;
      this.manifest = manifest;
      const files: string[] = [];
      for (const entry of Object.values(manifest.phrases)) files.push(entry.file);
      for (const entry of Object.values(manifest.numbers)) files.push(entry.file);
      // Музыка загружается по запросу, чтобы не декодировать все темы на телефоне.
      let done = 0;
      for (const file of files) {
        try {
          const buffer = await this.loadBuffer(file);
          this.buffers.set(file, buffer);
        } catch {
          // Файл в OGG — запасной путь для браузеров без AAC.
          const ogg = file.replace(/\.m4a$/, '.ogg');
          const buffer = await this.loadBuffer(ogg);
          this.buffers.set(file, buffer);
        }
        done += 1;
        this.emit({ progress: done / files.length });
      }
      this.emit({ ready: true, loading: false, progress: 1 });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'медиапакет не загрузился';
      this.emit({ loading: false, error: message, ready: false });
    } finally {
      this.preloadStarted = false;
    }
  }

  private async loadBuffer(path: string): Promise<AudioBuffer> {
    const response = await fetch(`/media/${path}`, { cache: 'force-cache' });
    if (!response.ok) {
      throw new Error(`нет файла ${path}`);
    }
    const data = await response.arrayBuffer();
    return this.ensureContext()!.decodeAudioData(data);
  }

  setMusicVolume(value: number): void {
    const volume = Math.min(1, Math.max(0, value));
    writeVolume(MUSIC_KEY, volume);
    if (this.musicGain && this.context) {
      this.musicGain.gain.setTargetAtTime(volume, this.context.currentTime, 0.05);
    }
    this.emit({ musicVolume: volume });
  }

  setVoiceVolume(value: number): void {
    const volume = Math.min(1, Math.max(0, value));
    writeVolume(VOICE_KEY, volume);
    if (this.voiceGain && this.context) {
      this.voiceGain.gain.setTargetAtTime(volume, this.context.currentTime, 0.05);
    }
    this.emit({ voiceVolume: volume });
  }

  has(id: string): boolean {
    return this.entry(id) !== null;
  }

  private entry(id: string): MediaEntry | null {
    if (!this.manifest) {
      return null;
    }
    return (
      this.manifest.phrases[id] ??
      this.manifest.numbers[id] ??
      this.manifest.music[id] ??
      null
    );
  }

  /** Фраза по ID; отсутствующий файл или заблокированный звук — молча пропускаем. */
  playPhrase(id: string, options: { gapMs?: number; delayMs?: number; duck?: boolean } = {}): void {
    this.playSequence([id], options);
  }

  /**
   * Последовательность фраз: P09/P14/P19 собираются из фразы и числа.
   * `gapMs` — пауза между файлами, `delayMs` — задержка старта от «сейчас».
   */
  playSequence(ids: string[], options: { gapMs?: number; delayMs?: number; duck?: boolean } = {}): void {
    const context = this.ensureContext();
    if (!context || !this.snapshot.unlocked || !this.snapshot.ready) {
      return;
    }
    this.stopVoice();
    let at = context.currentTime + (options.delayMs ?? 0) / 1000;
    const gap = (options.gapMs ?? 140) / 1000;
    for (const id of ids) {
      const entry = this.entry(id);
      const buffer = entry ? this.buffers.get(entry.file) : undefined;
      if (!entry || !buffer) {
        continue;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.voiceGain!);
      source.start(at);
      this.voiceSources.push(source);
      at += buffer.duration + gap;
    }
    if (options.duck) {
      this.duck(at - context.currentTime + 0.5);
    }
  }

  playMusic(id: string): void {
    const context = this.ensureContext();
    if (!context || !this.snapshot.unlocked || !this.snapshot.ready) {
      return;
    }
    if (this.snapshot.musicId === id && this.musicSource) {
      if (this.pendingMusic && this.pendingMusic !== id) {
        this.musicRequest += 1;
        this.pendingMusic = null;
      }
      return;
    }
    if (this.pendingMusic === id) {
      return;
    }
    const entry = this.manifest?.music[id];
    if (!entry) {
      return;
    }
    const request = ++this.musicRequest;
    this.pendingMusic = id;
    void (async () => {
      try {
        const buffer = this.buffers.get(entry.file) ??
          await this.loadBuffer(entry.file).catch(() => this.loadBuffer(entry.ogg));
        if (request !== this.musicRequest) return;
        this.buffers.set(entry.file, buffer);
        this.startMusic(id, entry, buffer);
      } catch {
        if (request === this.musicRequest) this.pendingMusic = null;
      }
    })();
  }

  private startMusic(id: string, entry: MediaEntry, buffer: AudioBuffer): void {
    const context = this.context;
    if (!context || !this.musicGain) return;
    this.stopMusic(1.2);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(1, context.currentTime + 1.5);
    gain.connect(this.musicGain!);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = entry.loop === true;
    source.connect(gain);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.musicSource === source) {
        this.musicSource = null;
        this.musicNodeGain = null;
        this.emit({ musicId: null });
      }
    };
    source.start();
    this.musicSource = source;
    this.musicNodeGain = gain;
    this.emit({ musicId: id });
  }

  stopMusic(fadeSec = 1.2): void {
    this.musicRequest += 1;
    this.pendingMusic = null;
    const context = this.context;
    if (!context) {
      return;
    }
    if (this.musicSource && this.musicNodeGain) {
      const previous = this.snapshot.musicId ? this.manifest?.music[this.snapshot.musicId] : null;
      if (previous) this.buffers.delete(previous.file);
      const source = this.musicSource;
      const gain = this.musicNodeGain;
      const now = context.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
      try {
        source.stop(now + fadeSec + 0.05);
      } catch {
        // Источник уже остановлен.
      }
    }
    this.musicSource = null;
    this.musicNodeGain = null;
    this.emit({ musicId: null });
  }

  /** P21: музыка уходит на −12 дБ на время реплики ведущего. */
  duck(durationSec = 1.5): void {
    const context = this.context;
    if (!context || !this.musicGain) {
      return;
    }
    const target = this.snapshot.musicVolume;
    const now = context.currentTime;
    this.musicGain.gain.cancelScheduledValues(now);
    this.musicGain.gain.setValueAtTime(target, now);
    this.musicGain.gain.linearRampToValueAtTime(target * 0.25, now + 0.15);
    this.musicGain.gain.setValueAtTime(target * 0.25, now + durationSec);
    this.musicGain.gain.linearRampToValueAtTime(target, now + durationSec + 0.5);
  }

  stopVoice(): void {
    for (const source of this.voiceSources) {
      try {
        source.stop();
      } catch {
        // Уже остановлен.
      }
    }
    this.voiceSources = [];
  }

  /** Сворачивание вкладки: всё замолкает, возврат не запускает звук сам. */
  stopAll(): void {
    this.stopVoice();
    this.stopMusic(0.1);
  }

  /** Полный сброс для тестов. */
  reset(): void {
    this.stopAll();
    this.buffers.clear();
    this.manifest = null;
    this.preloadStarted = false;
    this.snapshot = { ...this.snapshot, ready: false, loading: false, progress: 0, musicId: null };
  }
}

/** Один экземпляр на страницу: ведущий и игрок используют его же. */
export const audioEngine = new AudioEngine();
