import type { CheckAnswer, NightActionKind, Phase, Role } from '../api/protocol';

/** Названия фаз для пульта ведущего (шаг 3). */
export const PHASE_LABELS: Record<Phase, string> = {
  lobby: 'Лобби',
  dealing: 'Раздача ролей',
  greeting: 'Знакомство',
  night: 'Ночь',
  morning: 'Утро',
  day: 'День',
  defense: 'Оправдания выставленных',
  vote: 'Голосование',
  vote_speech: 'Оправдательные речи',
  last_word: 'Последнее слово',
  finished: 'Партия завершена',
  night_intro: 'Наступает ночь',
  mafia_meet: 'Знакомство мафии',
  mafia_shot: 'Выстрел мафии',
  don_check: 'Проверка дона',
  sheriff_check: 'Проверка шерифа',
  doctor_heal: 'Лечение доктора',
  night_resolve: 'Итоги ночи',
};

export function phaseLabel(phase: Phase): string {
  return PHASE_LABELS[phase];
}

/** Мафия и дон — «свои»; остальные роли не должны видеть команду. */
export function isMafiaRole(role: Role): boolean {
  return role === 'mafia' || role === 'don';
}

/** Экран «свои» показываем только мафии и только в фазе знакомства (§4.5 P-6). */
export function canSeeMafiaTeam(role: Role | null, phase: Phase | null): boolean {
  return role !== null && phase === 'mafia_meet' && isMafiaRole(role);
}

/** Ночные подфазы, в которых город видит «Город спит», а актор — свой выбор. */
export function isNightStoryPhase(phase: Phase | null): boolean {
  return (
    phase === 'night_intro' ||
    phase === 'mafia_meet' ||
    phase === 'mafia_shot' ||
    phase === 'don_check' ||
    phase === 'sheriff_check' ||
    phase === 'doctor_heal' ||
    phase === 'night_resolve'
  );
}

const ACTION_KIND: Partial<Record<Phase, NightActionKind>> = {
  mafia_shot: 'mafia_shot',
  don_check: 'don_check',
  sheriff_check: 'sheriff_check',
  doctor_heal: 'doctor_heal',
};

export function actionKindOfPhase(phase: Phase | null): NightActionKind | null {
  return phase === null ? null : (ACTION_KIND[phase] ?? null);
}

/** Инструкция игроку в его подфазе: что именно выбрать. */
export const ACTION_TITLES: Record<NightActionKind, { title: string; hint: string }> = {
  mafia_shot: {
    title: 'Выстрел мафии',
    hint: 'Выберите номер игрока, которого убирает мафия этой ночью.',
  },
  don_check: {
    title: 'Проверка дона',
    hint: 'Выберите номер игрока и узнайте, шериф он или нет.',
  },
  sheriff_check: {
    title: 'Проверка шерифа',
    hint: 'Выберите номер игрока и узнайте, мафия он или мирный.',
  },
  doctor_heal: {
    title: 'Лечение доктора',
    hint: 'Выберите номер игрока, которого лечите этой ночью. Себя тоже можно.',
  },
};

/** Названия ролей для публичных экранов (без описаний). */
export const ROLE_NAMES: Record<Role, string> = {
  civilian: 'Мирный житель',
  mafia: 'Мафия',
  don: 'Дон',
  sheriff: 'Шериф',
  doctor: 'Доктор',
};

/** Короткое напоминание о своей роли на дневном экране P-8. */
export const ROLE_HINTS: Record<Role, string> = {
  civilian: 'Слушайте обсуждение и голосуйте против мафии.',
  mafia: 'Днём не выдавайте себя; ночью выбирайте жертву.',
  don: 'Направляйте выстрел мафии и ищите шерифа.',
  sheriff: 'Ваши ночные проверки помогают городу решить, кого изгнать.',
  doctor: 'Ночью лечите того, кому угрожает мафия; себя тоже можно.',
};

/** Итоговые подписи финального экрана H-8/P-11. */
export const WINNER_LABELS: Record<'city' | 'mafia' | 'aborted', string> = {
  city: 'Победил город',
  mafia: 'Победила мафия',
  aborted: 'Партия прервана',
};

/** Подпись ответа проверки для игрока. */
export function checkAnswerLabel(answer: CheckAnswer): string {
  switch (answer) {
    case 'mafia':
      return 'Мафия';
    case 'civilian':
      return 'Мирный';
    case 'sheriff':
      return 'Шериф';
    case 'not_sheriff':
      return 'Не шериф';
  }
}
