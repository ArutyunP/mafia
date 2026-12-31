import { describe, expect, it } from 'vitest';
import {
  finalPhrases,
  mafiaListPhrases,
  morningPhrases,
  phaseAudio,
  remotePhaseAudio,
  victoryMusic,
  voteResultPhrases,
} from '../src/lib/audio-scenario';
import { numberPhraseId } from '../src/lib/audio';
import { PHRASE_CATALOG } from '../src/lib/phrase-catalog';

describe('фразы по фазам (§4.6.2)', () => {
  it('знакомство игроков сохраняет текущую музыку', () => {
    expect(phaseAudio('greeting', { roundNo: 0, mafiaCount: 2 })).toEqual({
      phrases: ['P23'],
      music: undefined,
    });
  });

  it('ночь и тихий день используют свои темы, утро останавливает музыку', () => {
    expect(phaseAudio('night_intro', { roundNo: 1, mafiaCount: 3 })).toEqual({
      phrases: ['P02'],
      music: 'M14',
    });
    expect(phaseAudio('mafia_shot', { roundNo: 1, mafiaCount: 3 })).toEqual({
      phrases: ['P04'],
      music: 'M14',
    });
    expect(phaseAudio('morning', { roundNo: 1, mafiaCount: 3 })).toEqual({
      phrases: ['P08'],
      music: null,
    });
    expect(phaseAudio('day', { roundNo: 1, mafiaCount: 3 })).toEqual({
      phrases: ['P11'],
      music: 'M16',
    });
  });

  it('знакомство мафии звучит только в первую ночь и при двух и более мафиози', () => {
    expect(phaseAudio('mafia_meet', { roundNo: 1, mafiaCount: 2 }).phrases).toEqual(['P03']);
    expect(phaseAudio('mafia_meet', { roundNo: 1, mafiaCount: 1 }).phrases).toEqual([]);
    expect(phaseAudio('mafia_meet', { roundNo: 2, mafiaCount: 2 }).phrases).toEqual([]);
  });

  it('голосование и финал используют свои темы', () => {
    expect(phaseAudio('vote', { roundNo: 1, mafiaCount: 3 }).music).toBe('M11');
    expect(phaseAudio('finished', { roundNo: 1, mafiaCount: 3 }).music).toBeUndefined();
    expect(victoryMusic('city')).toBe('M18');
    expect(victoryMusic('mafia')).toBe('M19');
    expect(victoryMusic('aborted')).toBe('M3');
    expect(phaseAudio('night_resolve', { roundNo: 1, mafiaCount: 3 }).music).toBe('M14');
  });

  it('объявляет сон и пробуждение с паузой независимо от состояния роли', () => {
    for (const [previousPhase, phase, sleep, wake, music] of [
      ['mafia_shot', 'don_check', 'P67', 'P05', 'M14'],
      ['don_check', 'sheriff_check', 'P68', 'P06', 'M10'],
      ['sheriff_check', 'doctor_heal', 'P69', 'P07', 'M13'],
    ] as const) {
      expect(phaseAudio(phase, { previousPhase, roundNo: 1, mafiaCount: 2 })).toEqual({
        phrases: [sleep, wake], music, gapMs: 6000,
      });
    }
    expect(phaseAudio('night_resolve', { previousPhase: 'doctor_heal', roundNo: 1, mafiaCount: 2 }).phrases).toEqual(['P70']);
  });
});

describe('звук на устройстве игрока (§4.6.5)', () => {
  it('в remote игрок слышит подфазу, в local — только ведущий', () => {
    expect(remotePhaseAudio(true, 'night_intro', { roundNo: 1, mafiaCount: 2 })).toEqual({
      phrases: ['P02'],
      music: 'M14',
    });
    expect(remotePhaseAudio(false, 'night_intro', { roundNo: 1, mafiaCount: 2 })).toBeNull();
  });

  it('в remote голосование звучит, финал выбирается по победителю', () => {
    expect(remotePhaseAudio(true, 'vote', { roundNo: 2, mafiaCount: 2 })?.music).toBe('M11');
    expect(remotePhaseAudio(true, 'finished', { roundNo: 2, mafiaCount: 2 })?.music).toBeUndefined();
  });
});

describe('номера мест', () => {  it('добивает номер до двух цифр', () => {
    expect(numberPhraseId(1)).toBe('n01');
    expect(numberPhraseId(9)).toBe('n09');
    expect(numberPhraseId(12)).toBe('n12');
    expect(numberPhraseId(20)).toBe('n20');
  });
});

describe('утро и голосование', () => {
  it('итог ночи: фраза и номер или «никто не погиб»', () => {
    expect(morningPhrases(4)).toEqual(['P09', 'n04']);
    expect(morningPhrases(null)).toEqual(['P10']);
  });

  it('итог голосования различает изгнание, первое равенство, повторное равенство и «никого»', () => {
    expect(
      voteResultPhrases({ roundNo: 1, eliminatedSeat: 3, tallies: [], tie: false, revote: false }),
    ).toEqual(['P14a', 'n03', 'P14b']);
    expect(
      voteResultPhrases({ roundNo: 1, eliminatedSeat: null, tallies: [], tie: true, revote: true }),
    ).toEqual(['P25']);
    expect(
      voteResultPhrases({
        roundNo: 2,
        eliminatedSeat: null,
        tallies: [],
        tie: true,
        revote: false,
        doubleExileQueued: true,
      }),
    ).toEqual(['P24']);
    expect(
      voteResultPhrases({
        roundNo: 1,
        eliminatedSeat: null,
        tallies: [],
        tie: false,
        revote: false,
      }),
    ).toEqual(['P16']);
  });

  it('P34: после изгнания с последним словом добавляет «У игрока N есть тридцать секунд на последнее слово»', () => {
    expect(
      voteResultPhrases({
        roundNo: 1,
        eliminatedSeat: 5,
        tallies: [],
        tie: false,
        revote: false,
        lastWord: true,
      }),
    ).toEqual(['P14a', 'n05', 'P14b', 'P34a', 'n05', 'P34b']);
    expect(
      voteResultPhrases({
        roundNo: 1,
        eliminatedSeat: 5,
        tallies: [],
        tie: false,
        revote: false,
        lastWord: false,
      }),
    ).toEqual(['P14a', 'n05', 'P14b']);
  });
});

describe('финал и мафия', () => {
  it('победитель и остановка партии', () => {
    expect(finalPhrases('city')).toEqual(['P17']);
    expect(finalPhrases('mafia')).toEqual(['P18']);
    expect(finalPhrases('aborted')).toEqual(['P20']);
  });

  it('список мафии — по возрастанию мест', () => {
    expect(mafiaListPhrases([2, 5])).toEqual(['P19a', 'n02', 'n05']);
    expect(mafiaListPhrases([])).toEqual([]);
  });
});

describe('каталог фраз для кнопки «повторить»', () => {
  it('содержит все озвученные P-фразы без дублей', () => {
    const ids = PHRASE_CATALOG.map((phrase) => phrase.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const required of ['P01', 'P08', 'P11', 'P12', 'P14a', 'P19a', 'P21', 'P22', 'P23']) {
      expect(ids).toContain(required);
    }
    expect(PHRASE_CATALOG.every((phrase) => phrase.label.length > 0)).toBe(true);
  });
});
