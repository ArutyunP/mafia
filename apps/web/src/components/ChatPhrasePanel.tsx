import { useEffect, useState } from 'react';
import {
  CHAT_PHRASE_CATEGORIES,
  CHAT_PHRASES,
  chatPhraseById,
  chatPhraseText,
  type ChatPhraseCategory,
} from '../lib/chat-phrases';

interface ChatPhrasePanelProps {
  mySeat: number | null;
  /** Живые места комнаты: из них выбирается цель фразы. */
  aliveSeats: number[];
  /** Ники по местам (в remote или когда известны). */
  nickBySeat?: Record<string, string> | null;
  busy?: boolean;
  /** Заголовок блока (по умолчанию «Фраза в чат комнаты»). */
  title?: string;
  hint?: string;
  onSend: (phraseId: string, targetSeat: number | null) => void;
}

/**
 * Этап 1.3 (Д-8, Д-9): пульт фраз игрока во время его речи. Игрок выбирает
 * категорию и фразу (ролевое заявление, обвинение, анализ и т. п.), при
 * необходимости — игрока, и отправляет фразу в общий чат комнаты. Боты
 * получают её как публичную реплику и учитывают в своих оценках.
 */
export function ChatPhrasePanel({
  mySeat,
  aliveSeats,
  nickBySeat = null,
  busy = false,
  title = 'Фраза в чат комнаты',
  hint = 'Выберите фразу — её увидят все игроки и учтут боты. Это замена вашей речи для ботов: голосом они не слышат.',
  onSend,
}: ChatPhrasePanelProps) {
  const [category, setCategory] = useState<ChatPhraseCategory>('defensive');
  const [phraseId, setPhraseId] = useState<string | null>(null);
  const [targetSeat, setTargetSeat] = useState<number | null>(null);
  const [sentNotice, setSentNotice] = useState<string | null>(null);

  const phrases = CHAT_PHRASES.filter((phrase) => phrase.category === category);
  const phrase = phraseId === null ? null : chatPhraseById(phraseId);
  const targets = aliveSeats.filter((seat) => seat !== mySeat);
  const ready =
    phrase !== null && (phrase.target === 'none' || (targetSeat !== null && targets.includes(targetSeat)));

  // Смена категории сбрасывает выбранную фразу и цель.
  useEffect(() => {
    setPhraseId(null);
    setTargetSeat(null);
  }, [category]);

  const send = (): void => {
    if (!phrase || !ready || busy) {
      return;
    }
    const target = phrase.target === 'required' ? targetSeat : null;
    onSend(phrase.id, target);
    setSentNotice(chatPhraseText(phrase, target));
    setPhraseId(null);
    setTargetSeat(null);
  };

  return (
    <section className="panel chat-phrase-panel" aria-labelledby="chat-phrase-title">
      <p className="eyebrow">Ваша речь</p>
      <h2 id="chat-phrase-title">{title}</h2>
      <p className="hint">{hint}</p>

      <div className="chat-category-row" role="tablist" aria-label="Категории фраз">
        {CHAT_PHRASE_CATEGORIES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={category === item.id}
            className={
              category === item.id
                ? 'button button-small chat-category is-selected'
                : 'button button-small button-secondary chat-category'
            }
            onClick={() => setCategory(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <ul className="chat-phrase-list" aria-label="Варианты фраз">
        {phrases.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={
                phraseId === item.id
                  ? 'chat-phrase-option is-selected'
                  : 'chat-phrase-option'
              }
              aria-pressed={phraseId === item.id}
              disabled={busy}
              onClick={() => {
                setPhraseId(item.id);
                setSentNotice(null);
                if (item.target === 'none') {
                  setTargetSeat(null);
                }
              }}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>

      {phrase?.target === 'required' && (
        <div className="chat-target" role="group" aria-label="Выберите игрока">
          <p className="hint">Кому адресована фраза?</p>
          <div className="seat-grid">
            {targets.map((seat) => {
              const nick = nickBySeat?.[String(seat)] ?? null;
              return (
                <button
                  key={seat}
                  type="button"
                  className={
                    targetSeat === seat ? 'seat-button is-selected' : 'seat-button'
                  }
                  aria-pressed={targetSeat === seat}
                  aria-label={
                    nick === null
                      ? `Игрок №${seat}`
                      : `Игрок №${seat} (${nick})`
                  }
                  disabled={busy}
                  onClick={() => setTargetSeat(seat)}
                >
                  <span className="seat-number">{seat}</span>
                  {nick !== null && <span className="seat-nick">{nick}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {phrase && (
        <p className="chat-phrase-preview" role="status">
          «{chatPhraseText(phrase, phrase.target === 'required' ? targetSeat : null)}»
        </p>
      )}
      <button
        type="button"
        className="button button-primary button-large chat-phrase-send"
        disabled={!ready || busy}
        onClick={send}
      >
        {busy ? 'Отправляем…' : 'Сказать в чат'}
      </button>
      {sentNotice && (
        <p className="hint hint-good" role="status">
          Сказано: «{sentNotice}»
        </p>
      )}
    </section>
  );
}
