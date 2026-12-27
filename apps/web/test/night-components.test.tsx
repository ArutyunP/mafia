import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionOptionsPayload,
  CheckResultPayload,
  HostActionsStatePayload,
  MorningResultPayload,
  PhaseChangedPayload,
  VoteSpeechPayload,
} from '../src/api/protocol';
import { CheckAnswerBanner } from '../src/components/CheckAnswerBanner';
import { GreetingPanel } from '../src/components/GreetingPanel';
import { HostGamePanel } from '../src/components/HostGamePanel';
import { NightActionPanel } from '../src/components/NightActionPanel';
import { CitySleepPanel, MorningPanel } from '../src/components/NightPanels';

function makeOptions(overrides: Partial<ActionOptionsPayload> = {}): ActionOptionsPayload {
  return {
    phaseId: 'game:1:mafia_shot',
    phase: 'mafia_shot',
    seats: [1, 2, 3, 4],
    disabledSeats: [],
    disabledReasons: {},
    nickBySeat: null,
    canSkip: false,
    deadlineAt: null,
    selectedSeat: null,
    ...overrides,
  };
}

function renderAction(overrides: Partial<ActionOptionsPayload> = {}) {
  const onSelect = vi.fn();
  const onSubmit = vi.fn();
  render(
    <NightActionPanel
      options={makeOptions(overrides)}
      selectedSeat={null}
      acceptedSeat={null}
      highlight
      busy={false}
      onSelect={onSelect}
      onSubmit={onSubmit}
    />,
  );
  return { onSelect, onSubmit };
}

describe('ночной выбор игрока', () => {
  it('показывает только номера живых игроков, без имён', () => {
    renderAction();
    expect(screen.getByRole('button', { name: 'Игрок №1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Игрок №4' })).toBeTruthy();
    expect(screen.queryByText('Аня')).toBeNull();
    expect(screen.queryByText('Борис')).toBeNull();
  });

  it('в удалённой игре подписывает номер ником (UI-5)', () => {
    renderAction({ nickBySeat: { '1': 'Аня', '2': 'Борис', '3': 'Вера', '4': 'Глеб' } });

    expect(screen.getByText('Аня')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Игрок №2 (Борис)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Игрок №4 (Глеб)' })).toBeTruthy();
  });

  it('выбор номера передаётся наверх', () => {
    const { onSelect } = renderAction();
    fireEvent.click(screen.getByRole('button', { name: 'Игрок №3' }));
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it('запрещённая цель доктора недоступна и объяснена', () => {
    renderAction({
      phase: 'doctor_heal',
      phaseId: 'game:2:doctor_heal',
      disabledSeats: [2],
      disabledReasons: { '2': 'нельзя лечить две ночи подряд' },
    });
    const button = screen.getByRole('button', {
      name: 'Игрок №2 — нельзя лечить две ночи подряд',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/нельзя лечить две ночи подряд/)).toBeTruthy();
  });

  it('без выбора кнопка подтверждения неактивна', () => {
    renderAction();
    const confirm = screen.getByRole('button', { name: 'Подтвердить' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
  });

  it('после принятого выбора показывает статус вместо кнопки', () => {
    render(
      <NightActionPanel
        options={makeOptions({ selectedSeat: 2 })}
        selectedSeat={2}
        acceptedSeat={2}
        highlight
        busy={false}
        onSelect={() => {}}
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Выбор принят: №2');
    expect(screen.queryByRole('button', { name: 'Подтвердить' })).toBeNull();
  });
});

describe('ответ проверки', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('скрывается сам через 20 секунд', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const check: CheckResultPayload = {
      phaseId: 'game:1:sheriff_check',
      targetSeat: 3,
      answer: 'mafia',
    };
    render(<CheckAnswerBanner check={check} onDismiss={onDismiss} />);
    expect(screen.getByText('Мафия')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(19_999);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('закрывается кнопкой «Понятно»', () => {
    const onDismiss = vi.fn();
    render(
      <CheckAnswerBanner
        check={{ phaseId: 'game:1:don_check', targetSeat: 5, answer: 'sheriff' }}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByText('Шериф')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Понятно' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('экраны ожидания и утра', () => {
  it('чужая подфаза показывает «Город спит» без подробностей', () => {
    render(<CitySleepPanel phase="sheriff_check" deadlineAt={null} />);
    expect(screen.getByText('Город спит')).toBeTruthy();
    expect(screen.queryByText(/шериф/i)).toBeNull();
  });

  it('знакомство показывает игроков по порядку и предлагает начать первую ночь', () => {
    render(
      <GreetingPanel seat={3} nick="Вера" />,
    );
    expect(screen.getByText('Давайте познакомимся')).toBeTruthy();
    expect(screen.getByText(/№3, Вера/)).toBeTruthy();
    expect(screen.getByText(/пару слов о себе/)).toBeTruthy();
  });

  it('утро сообщает о погибшем игроке', () => {
    render(
      <MorningPanel
        result={{ killedSeat: 4, healed: false }}
        eliminated={null}
        roundNo={1}
      />,
    );
    expect(screen.getByText(/погиб игрок №4/)).toBeTruthy();
  });

  it('утро без жертв и с раскрытой ролью', () => {
    const { rerender } = render(
      <MorningPanel result={{ killedSeat: null, healed: true }} eliminated={null} roundNo={1} />,
    );
    expect(screen.getByText(/никто не погиб/)).toBeTruthy();

    rerender(
      <MorningPanel
        result={{ killedSeat: 2, healed: false }}
        eliminated={{ seat: 2, cause: 'night', roundNo: 1, role: 'don' }}
        roundNo={1}
      />,
    );
    expect(screen.getByText(/погиб игрок №2 — Дон/)).toBeTruthy();
  });
});

function phase(overrides: Partial<PhaseChangedPayload> = {}): PhaseChangedPayload {
  return {
    phaseId: 'game:1:mafia_shot',
    phase: 'mafia_shot',
    roundNo: 1,
    deadlineAt: null,
    durationMs: 0,
    nextPhase: null,
    ...overrides,
  };
}

function makeActions(overrides: Partial<HostActionsStatePayload> = {}): HostActionsStatePayload {
  return {
    phaseId: 'game:1:mafia_shot',
    phase: 'mafia_shot',
    roundNo: 1,
    deadlineAt: null,
    expected: [
      { seat: 2, nick: 'Аня', role: 'mafia', done: true, targetSeat: 4, answer: null },
      { seat: 5, nick: 'Борис', role: 'don', done: false, targetSeat: null, answer: null },
    ],
    doneCount: 1,
    waitingCount: 1,
    ...overrides,
  };
}

function renderHost(
  overrides: {
    phase?: PhaseChangedPayload | null;
    actions?: HostActionsStatePayload | null;
    morning?: MorningResultPayload | null;
    seatNicks?: Record<number, string>;
    voteSpeech?: VoteSpeechPayload | null;
  } = {},
) {
  const onNext = vi.fn();
  render(
    <HostGamePanel
      code="ABC234"
      phase={overrides.phase ?? phase()}
      votingMode="host"
      cardViews={null}
      actions={overrides.actions ?? makeActions()}
      nightResult={null}
      morning={overrides.morning ?? null}
      voteState={null}
      voteResult={null}
      voteSpeech={overrides.voteSpeech ?? null}
      dayTimer={null}
      dayTimerSec={0}
      seatNicks={overrides.seatNicks ?? {}}
      timerBusy={false}
      advancing={false}
      cardBusy={false}
      voteBusy={false}
      error={null}
      onDismissError={() => {}}
      onNext={onNext}
      onHostVote={() => {}}
      onCloseVote={() => {}}
      onDayTimerStart={() => {}}
      onDayTimerStop={() => {}}
      onGrant={() => {}}
      onDeny={() => {}}
    />,
  );
  return { onNext };
}

describe('пульт ведущего: ночь', () => {
  it('показывает прогресс и закрывает подфазу', () => {
    const { onNext } = renderHost();
    expect(screen.getByText(/Сделали выбор: 1 из 2/)).toBeTruthy();
    expect(screen.getByText(/Ждём 1/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть подфазу' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('раздача предлагает перейти к знакомству', () => {
    renderHost({ phase: phase({ phase: 'dealing', phaseId: 'game:0:dealing' }), actions: null });
    expect(screen.getByRole('button', { name: 'Начать знакомство' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Начать ночь' })).toBeNull();
  });

  it('знакомство показывает места с никами и ведёт к первой ночи', () => {
    const { onNext } = renderHost({
      phase: phase({ phase: 'greeting', phaseId: 'game:0:greeting', deadlineAt: null }),
      actions: null,
      seatNicks: { 2: 'Борис', 1: 'Аня' },
    });
    expect(screen.getByText('Знакомство')).toBeTruthy();
    expect(screen.getByText('Аня')).toBeTruthy();
    expect(screen.getByText('Борис')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Начать первую ночь' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('утро показывает итог и ведёт к дню', () => {
    const { onNext } = renderHost({
      phase: phase({ phase: 'morning', phaseId: 'game:1:morning', deadlineAt: null }),
      actions: null,
      morning: { killedSeat: 3, healed: false },
    });
    expect(screen.getByText(/погиб игрок №3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Перейти к дню' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});

describe('пульт ведущего: оправдательные речи', () => {
  const speechPhase = phase({
    phase: 'vote_speech',
    phaseId: 'game:1:vote_speech',
    deadlineAt: Date.now() + 30_000,
    durationMs: 30_000,
  });

  it('показывает говорящего кандидата и передаёт слово следующему', () => {
    const { onNext } = renderHost({
      phase: speechPhase,
      actions: null,
      seatNicks: { 1: 'Аня', 4: 'Борис' },
      voteSpeech: {
        roundNo: 2,
        candidates: [1, 4],
        speakerSeat: 1,
        speakerIndex: 0,
        total: 2,
        deadlineAt: Date.now() + 30_000,
        durationSec: 30,
        nickBySeat: null,
      },
    });
    expect(screen.getByRole('heading', { name: 'Оправдательные речи' })).toBeTruthy();
    expect(screen.getByText(/Говорит игрок №1 — Аня/)).toBeTruthy();
    expect(screen.getByText(/Кандидат 1 из 2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Следующий выступающий' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('после последнего кандидата предлагает начать переголосование', () => {
    const { onNext } = renderHost({
      phase: speechPhase,
      actions: null,
      voteSpeech: {
        roundNo: 2,
        candidates: [1, 4],
        speakerSeat: 4,
        speakerIndex: 1,
        total: 2,
        deadlineAt: Date.now() + 30_000,
        durationSec: 30,
        nickBySeat: null,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Начать переголосование' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});
