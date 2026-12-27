import type {
  LastWordPayload,
  MafiaHintPayload,
  SpeechPayload,
} from '../api/protocol';
import { useCountdown } from '../lib/useCountdown';

/** Лента реплик ботов (§4.11.3): последние 20 сообщений, текст и номер автора. */
export function SpeechFeed({ speeches }: { speeches: SpeechPayload[] }) {
  if (speeches.length === 0) {
    return null;
  }
  return (
    <section className="panel speech-feed" aria-labelledby="speech-feed-title">
      <h2 id="speech-feed-title">Лента реплик</h2>
      <ul className="speech-list">
        {speeches.slice(-20).map((speech, index) => (
          <li key={`${speech.at}-${speech.seat}-${speech.kind}-${index}`} className="speech-item">
            <span className="views-seat">№{speech.seat}</span>
            <span className="views-nick">{speech.nick}</span>
            <span className="speech-text">{speech.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface LastWordPanelProps {
  lastWord: LastWordPayload | null;
  mySeat: number | null;
}

/** P-12: последнее слово изгнанного голосованием (до 30 с, §4.11.4). */
export function LastWordPanel({ lastWord, mySeat }: LastWordPanelProps) {
  const remaining = useCountdown(lastWord?.deadlineAt ?? null);
  if (!lastWord) {
    return (
      <section className="panel last-word-panel" aria-labelledby="last-word-title">
        <p className="eyebrow">Последнее слово</p>
        <h2 id="last-word-title">Слово изгнанному</h2>
        <p className="muted">Готовим последнее слово…</p>
      </section>
    );
  }
  const isSpeaker = mySeat !== null && mySeat === lastWord.seat;
  return (
    <section className="panel last-word-panel" aria-labelledby="last-word-title">
      <p className="eyebrow">Последнее слово</p>
      <h2 id="last-word-title">{isSpeaker ? 'У вас последнее слово' : 'Последнее слово'}</h2>
      <p className="last-word-speaker" role="status">
        Говорит игрок №{lastWord.seat} — {lastWord.nick}
      </p>
      {lastWord.deadlineAt !== null && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}
      <p>
        {isSpeaker
          ? 'Вы изгнаны голосованием. У вас есть время сказать последнее слово городу.'
          : 'Выслушайте изгнанного игрока. После слова партия продолжится.'}
      </p>
    </section>
  );
}

/** P-13: подсказка дона мафии-человеку в фазе выстрела (Б-12). */
export function MafiaHintBanner({ hint }: { hint: MafiaHintPayload | null }) {
  if (!hint) {
    return null;
  }
  return (
    <div className="banner banner-hint" role="status" aria-live="polite">
      <strong>Подсказка дона.</strong> {hint.text}
    </div>
  );
}
