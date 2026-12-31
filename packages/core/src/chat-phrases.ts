import type { SpeechKind } from './types.js';

/** Категории фраз чата комнаты (этап 1.3, Д-9). */
export type ChatPhraseCategory = 'defensive' | 'assertive' | 'analytical' | 'doubtful' | 'other';

export interface ChatPhraseCategoryInfo {
  id: ChatPhraseCategory;
  label: string;
}

export const CHAT_PHRASE_CATEGORIES: readonly ChatPhraseCategoryInfo[] = [
  { id: 'defensive', label: 'Оправдательные' },
  { id: 'assertive', label: 'Утверждающие' },
  { id: 'analytical', label: 'Аналитические' },
  { id: 'doubtful', label: 'Сомневающиеся' },
  { id: 'other', label: 'Прочие' },
];

export type ChatPhraseTarget = 'none' | 'required';

export interface ChatPhraseDef {
  id: string;
  category: ChatPhraseCategory;
  /** Краткая подпись кнопки/пункта списка. */
  label: string;
  /** Текст реплики; `{seat}` заменяется на «№N». */
  text: string;
  target: ChatPhraseTarget;
  /** Вид события `player_speech`, который получают боты. */
  kind: SpeechKind;
}

/**
 * Общеигровые фразы чата комнаты (Д-8, Д-9). Ролевые заявления (шериф, доктор,
 * мирный) используют те же виды реплик, что и боты, поэтому боты учитывают их
 * в вероятностной модели убеждений (Б-55…Б-57).
 */
export const CHAT_PHRASES: readonly ChatPhraseDef[] = [
  {
    id: 'd_civilian',
    category: 'defensive',
    label: 'Я обычный мирный житель',
    text: 'Я обычный мирный житель.',
    target: 'none',
    kind: 'claim_civilian',
  },
  {
    id: 'd_not_mafia',
    category: 'defensive',
    label: 'Я не мафия',
    text: 'Я не мафия, я на стороне города.',
    target: 'none',
    kind: 'chat_defend',
  },
  {
    id: 'd_trust',
    category: 'defensive',
    label: 'Не голосуйте против меня',
    text: 'Не голосуйте против меня, я приношу пользу городу.',
    target: 'none',
    kind: 'chat_defend',
  },
  {
    id: 'a_claim_sheriff',
    category: 'assertive',
    label: 'Я шериф',
    text: 'Я шериф.',
    target: 'none',
    kind: 'sheriff_reveal',
  },
  {
    id: 'a_claim_doctor',
    category: 'assertive',
    label: 'Я доктор',
    text: 'Я доктор.',
    target: 'none',
    kind: 'doctor_reveal',
  },
  {
    id: 'a_sheriff_mafia',
    category: 'assertive',
    label: 'Я шериф: игрок — мафия',
    text: 'Я шериф. Я проверил игрока {seat} — он мафия.',
    target: 'required',
    kind: 'sheriff_found_mafia',
  },
  {
    id: 'a_sheriff_civilian',
    category: 'assertive',
    label: 'Я шериф: игрок — мирный',
    text: 'Я шериф. Я проверил игрока {seat} — он мирный.',
    target: 'required',
    kind: 'sheriff_found_civilian',
  },
  {
    id: 'a_mafia',
    category: 'assertive',
    label: 'Уверен, что игрок — мафия',
    text: 'Я уверен, что игрок {seat} — мафия.',
    target: 'required',
    kind: 'chat_accuse',
  },
  {
    id: 'a_innocent',
    category: 'assertive',
    label: 'Уверен, что игрок — мирный',
    text: 'Я уверен, что игрок {seat} — мирный.',
    target: 'required',
    kind: 'chat_assert',
  },
  {
    id: 'an_suspicious',
    category: 'analytical',
    label: 'Похоже, игрок — мафия',
    text: 'Я думаю, что игрок {seat} — мафия: он ведёт себя подозрительно.',
    target: 'required',
    kind: 'chat_accuse',
  },
  {
    id: 'an_quiet',
    category: 'analytical',
    label: 'Игрок молчит — это подозрительно',
    text: 'Игрок {seat} почти не участвует в обсуждении — это подозрительно.',
    target: 'required',
    kind: 'chat_accuse',
  },
  {
    id: 'an_pressure',
    category: 'analytical',
    label: 'Не нравится, как игрок обвиняет',
    text: 'Мне не нравится, как игрок {seat} обвиняет других.',
    target: 'required',
    kind: 'chat_accuse',
  },
  {
    id: 'an_trust',
    category: 'analytical',
    label: 'Доверяю игроку',
    text: 'Я доверяю игроку {seat}: его слова выглядят убедительно.',
    target: 'required',
    kind: 'chat_support',
  },
  {
    id: 'q_unsure',
    category: 'doubtful',
    label: 'Пока не уверен, кого подозревать',
    text: 'Я пока не уверен, кого подозревать.',
    target: 'none',
    kind: 'chat_doubt',
  },
  {
    id: 'q_maybe',
    category: 'doubtful',
    label: 'Не уверен, но игрок подозрительный',
    text: 'Я не уверен, но игрок {seat} кажется мне подозрительным.',
    target: 'required',
    kind: 'chat_accuse',
  },
  {
    id: 'q_listen',
    category: 'doubtful',
    label: 'Давайте послушаем остальных',
    text: 'Давайте послушаем остальных, мне сложно определиться.',
    target: 'none',
    kind: 'chat_doubt',
  },
  {
    id: 'o_pass',
    category: 'other',
    label: 'Воздерживаюсь от обвинений',
    text: 'Я воздерживаюсь от обвинений.',
    target: 'none',
    kind: 'chat_other',
  },
  {
    id: 'o_hello',
    category: 'other',
    label: 'Приятно познакомиться',
    text: 'Приятно познакомиться, играем на победу города!',
    target: 'none',
    kind: 'chat_other',
  },
  {
    id: 'o_thanks',
    category: 'other',
    label: 'Спасибо, выслушал город',
    text: 'Спасибо, я выслушал мнение города.',
    target: 'none',
    kind: 'chat_other',
  },
];

export function chatPhraseById(id: string): ChatPhraseDef | null {
  return CHAT_PHRASES.find((phrase) => phrase.id === id) ?? null;
}

/** Текст фразы с подстановкой номера цели; для фраз без цели `targetSeat` не нужен. */
export function chatPhraseText(phrase: ChatPhraseDef, targetSeat: number | null): string {
  if (phrase.target === 'none' || targetSeat === null) {
    return phrase.text.replace('{seat}', '…');
  }
  return phrase.text.replace('{seat}', `№${targetSeat}`);
}

/** Виды реплик чата, которым разрешено повторяться в одной фазе (Д-9). */
export function isChatSpeechKind(kind: string): boolean {
  return kind.startsWith('chat_');
}

/** Озвучка реплик разных видов для мафии; используется и тестами. */
export function speechKindsForChat(): SpeechKind[] {
  return [...new Set(CHAT_PHRASES.map((phrase) => phrase.kind))];
}
