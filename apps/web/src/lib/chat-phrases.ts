/**
 * Фразы чата комнаты (этап 1.3, Д-8, Д-9). Копия каталога ядра
 * `packages/core/src/chat-phrases.ts` для интерфейса телефона.
 */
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

export interface ChatPhraseView {
  id: string;
  category: ChatPhraseCategory;
  label: string;
  text: string;
  target: 'none' | 'required';
}

export const CHAT_PHRASES: readonly ChatPhraseView[] = [
  { id: 'd_civilian', category: 'defensive', label: 'Я обычный мирный житель', text: 'Я обычный мирный житель.', target: 'none' },
  { id: 'd_not_mafia', category: 'defensive', label: 'Я не мафия', text: 'Я не мафия, я на стороне города.', target: 'none' },
  { id: 'd_trust', category: 'defensive', label: 'Не голосуйте против меня', text: 'Не голосуйте против меня, я приношу пользу городу.', target: 'none' },
  { id: 'a_claim_sheriff', category: 'assertive', label: 'Я шериф', text: 'Я шериф.', target: 'none' },
  { id: 'a_claim_doctor', category: 'assertive', label: 'Я доктор', text: 'Я доктор.', target: 'none' },
  { id: 'a_sheriff_mafia', category: 'assertive', label: 'Я шериф: игрок — мафия', text: 'Я шериф. Я проверил игрока {seat} — он мафия.', target: 'required' },
  { id: 'a_sheriff_civilian', category: 'assertive', label: 'Я шериф: игрок — мирный', text: 'Я шериф. Я проверил игрока {seat} — он мирный.', target: 'required' },
  { id: 'a_mafia', category: 'assertive', label: 'Уверен, что игрок — мафия', text: 'Я уверен, что игрок {seat} — мафия.', target: 'required' },
  { id: 'a_innocent', category: 'assertive', label: 'Уверен, что игрок — мирный', text: 'Я уверен, что игрок {seat} — мирный.', target: 'required' },
  { id: 'an_suspicious', category: 'analytical', label: 'Похоже, игрок — мафия', text: 'Я думаю, что игрок {seat} — мафия: он ведёт себя подозрительно.', target: 'required' },
  { id: 'an_quiet', category: 'analytical', label: 'Игрок молчит — это подозрительно', text: 'Игрок {seat} почти не участвует в обсуждении — это подозрительно.', target: 'required' },
  { id: 'an_pressure', category: 'analytical', label: 'Не нравится, как игрок обвиняет', text: 'Мне не нравится, как игрок {seat} обвиняет других.', target: 'required' },
  { id: 'an_trust', category: 'analytical', label: 'Доверяю игроку', text: 'Я доверяю игроку {seat}: его слова выглядят убедительно.', target: 'required' },
  { id: 'q_unsure', category: 'doubtful', label: 'Пока не уверен, кого подозревать', text: 'Я пока не уверен, кого подозревать.', target: 'none' },
  { id: 'q_maybe', category: 'doubtful', label: 'Не уверен, но игрок подозрительный', text: 'Я не уверен, но игрок {seat} кажется мне подозрительным.', target: 'required' },
  { id: 'q_listen', category: 'doubtful', label: 'Давайте послушаем остальных', text: 'Давайте послушаем остальных, мне сложно определиться.', target: 'none' },
  { id: 'o_pass', category: 'other', label: 'Воздерживаюсь от обвинений', text: 'Я воздерживаюсь от обвинений.', target: 'none' },
  { id: 'o_hello', category: 'other', label: 'Приятно познакомиться', text: 'Приятно познакомиться, играем на победу города!', target: 'none' },
  { id: 'o_thanks', category: 'other', label: 'Спасибо, выслушал город', text: 'Спасибо, я выслушал мнение города.', target: 'none' },
];

export function chatPhraseById(id: string): ChatPhraseView | null {
  return CHAT_PHRASES.find((phrase) => phrase.id === id) ?? null;
}

export function chatPhraseText(phrase: ChatPhraseView, targetSeat: number | null): string {
  if (phrase.target === 'none' || targetSeat === null) {
    return phrase.text.replace('{seat}', '…');
  }
  return phrase.text.replace('{seat}', `№${targetSeat}`);
}
