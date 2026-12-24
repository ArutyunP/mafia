"""Синтез фраз Silero TTS (локально, CPU).

Запускается генератором `tools/tts/generate.ts`; читает JSON-задание и пишет WAV
в каталог из задания. В рантайме игры не используется (§4.6.1).

Формат задания:
{
  "model": "v4_ru",
  "speaker": "eugene",
  "sample_rate": 48000,
  "sentence_pause_ms": 220,
  "out_dir": "media/src/phrases",
  "items": [{"id": "P01", "text": "...", "out": "p01_welcome.wav"}]
}
"""

import json
import os
import re
import sys
import wave

import numpy as np

SENTENCE_SPLIT = re.compile(r"(?<=[.!?…])\s+")


def trim_silence(samples: np.ndarray, threshold: float = 0.01, keep_ms: int = 30, sample_rate: int = 48000) -> np.ndarray:
    """Убирает тишину по краям, оставляя короткий хвост (§4.6.5: ≤ 50 мс)."""
    if samples.size == 0:
        return samples
    loud = np.where(np.abs(samples) > threshold)[0]
    if loud.size == 0:
        return np.zeros(0, dtype=np.float32)
    keep = int(sample_rate * keep_ms / 1000)
    start = max(0, int(loud[0]) - keep)
    end = min(samples.size, int(loud[-1]) + keep)
    return samples[start:end]


def write_wav(path: str, samples: np.ndarray, sample_rate: int) -> None:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767).astype(np.int16)
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: silero_synth.py job.json", file=sys.stderr)
        return 2
    with open(sys.argv[1], "r", encoding="utf-8") as handle:
        job = json.load(handle)

    model_name = job.get("model", "v4_ru")
    speaker = job.get("speaker", "eugene")
    sample_rate = int(job.get("sample_rate", 48000))
    pause_ms = int(job.get("sentence_pause_ms", 220))
    out_dir = job["out_dir"]
    os.makedirs(out_dir, exist_ok=True)

    from silero import silero_tts

    model, _example = silero_tts(language="ru", speaker=model_name)

    results = []
    for item in job["items"]:
        parts = [part.strip() for part in SENTENCE_SPLIT.split(item["text"].strip()) if part.strip()]
        chunks = []
        pause = np.zeros(int(sample_rate * pause_ms / 1000), dtype=np.float32)
        for index, part in enumerate(parts):
            audio = model.apply_tts(text=part, speaker=speaker, sample_rate=sample_rate)
            chunk = trim_silence(audio.numpy().astype(np.float32), sample_rate=sample_rate)
            if index:
                chunks.append(pause)
            chunks.append(chunk)
        samples = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        path = os.path.join(out_dir, item["out"])
        write_wav(path, samples, sample_rate)
        results.append({
            "id": item["id"],
            "file": path,
            "durationMs": int(round(samples.size / sample_rate * 1000)),
        })
        print(f"  {item['id']}: {results[-1]['durationMs']} мс", flush=True)

    print(json.dumps({"items": results}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
