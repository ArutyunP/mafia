import { describe, expect, it } from 'vitest';
import { actionKindOfPhase, checkAnswerLabel, isNightStoryPhase } from '../src/lib/phases';

describe('фазы ночи', () => {
  it('определяет действие по подфазе', () => {
    expect(actionKindOfPhase('mafia_shot')).toBe('mafia_shot');
    expect(actionKindOfPhase('don_check')).toBe('don_check');
    expect(actionKindOfPhase('sheriff_check')).toBe('sheriff_check');
    expect(actionKindOfPhase('doctor_heal')).toBe('doctor_heal');
    expect(actionKindOfPhase('night_intro')).toBeNull();
    expect(actionKindOfPhase('morning')).toBeNull();
    expect(actionKindOfPhase(null)).toBeNull();
  });

  it('относит подфазы к ночному рассказу', () => {
    expect(isNightStoryPhase('night_intro')).toBe(true);
    expect(isNightStoryPhase('mafia_meet')).toBe(true);
    expect(isNightStoryPhase('doctor_heal')).toBe(true);
    expect(isNightStoryPhase('night_resolve')).toBe(true);
    expect(isNightStoryPhase('morning')).toBe(false);
    expect(isNightStoryPhase(null)).toBe(false);
  });

  it('переводит ответы проверок на русский', () => {
    expect(checkAnswerLabel('mafia')).toBe('Мафия');
    expect(checkAnswerLabel('civilian')).toBe('Мирный');
    expect(checkAnswerLabel('sheriff')).toBe('Шериф');
    expect(checkAnswerLabel('not_sheriff')).toBe('Не шериф');
  });
});
