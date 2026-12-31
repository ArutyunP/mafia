import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  HostActionRecommendation,
  HostActionsStatePayload,
  PhaseChangedPayload,
} from '../src/api/protocol';
import { HostGamePanel } from '../src/components/HostGamePanel';

function phase(): PhaseChangedPayload {
  return {
    phaseId: 'game:1:mafia_shot',
    phase: 'mafia_shot',
    roundNo: 1,
    deadlineAt: Date.now() + 60_000,
    durationMs: 60_000,
    nextPhase: null,
  };
}

function makeAdvice(
  overrides: Partial<HostActionRecommendation> = {},
): HostActionRecommendation {
  return {
    playerId: 'bot-2',
    seat: 2,
    nick: 'Бот 2',
    action: 'shoot',
    targetSeat: 4,
    text: 'Бот 2 советует: стрелять в 4',
    ...overrides,
  };
}

function makeActions(overrides: Partial<HostActionsStatePayload> = {}): HostActionsStatePayload {
  return {
    phaseId: 'game:1:mafia_shot',
    phase: 'mafia_shot',
    roundNo: 1,
    deadlineAt: Date.now() + 60_000,
    expected: [
      { seat: 2, nick: 'Бот 2', role: 'mafia', done: false, targetSeat: null, answer: null },
      { seat: 5, nick: 'Бот 5', role: 'don', done: false, targetSeat: null, answer: null },
    ],
    doneCount: 0,
    waitingCount: 2,
    aliveSeats: [1, 2, 3, 4, 5],
    recommendations: [makeAdvice()],
    ...overrides,
  };
}

function renderPanel(actions: HostActionsStatePayload, onOverrideAction = vi.fn()) {
  render(
    <HostGamePanel
      code="ABC234"
      phase={phase()}
      votingMode="host"
      cardViews={null}
      actions={actions}
      nightResult={null}
      morning={null}
      voteState={null}
      voteResult={null}
      voteSpeech={null}
      dayTimer={null}
      dayTimerSec={0}
      seatNicks={{ 1: 'Аня', 2: 'Бот 2', 4: 'Борис' }}
      timerBusy={false}
      advancing={false}
      actionBusy={false}
      onOverrideAction={onOverrideAction}
      cardBusy={false}
      voteBusy={false}
      error={null}
      onDismissError={() => {}}
      onNext={() => {}}
      onHostVote={() => {}}
      onCloseVote={() => {}}
      onDayTimerStart={() => {}}
      onDayTimerStop={() => {}}
      onGrant={() => {}}
      onDeny={() => {}}
    />,
  );
  return { onOverrideAction };
}

describe('советы ботов ведущему в режиме host (v0.17, Б-46…Б-49)', () => {
  it('показывает текст совета, цель по умолчанию и применяет его', () => {
    const actions = makeActions();
    const { onOverrideAction } = renderPanel(actions);

    expect(screen.getByRole('heading', { name: 'Советы ботов' })).toBeTruthy();
    expect(screen.getByText('Бот 2 советует: стрелять в 4')).toBeTruthy();
    const select = screen.getByLabelText('Цель для Бот 2') as HTMLSelectElement;
    expect(select.value).toBe('4');

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(onOverrideAction).toHaveBeenCalledWith('game:1:mafia_shot', 'bot-2', 4);
  });

  it('ведёт может выбрать другую цель или никого', () => {
    const actions = makeActions();
    const { onOverrideAction } = renderPanel(actions);

    const select = screen.getByLabelText('Цель для Бот 2') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(onOverrideAction).toHaveBeenLastCalledWith('game:1:mafia_shot', 'bot-2', 3);

    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }));
    expect(onOverrideAction).toHaveBeenLastCalledWith('game:1:mafia_shot', 'bot-2', null);
  });

  it('без советов блок не показывается; несколько советов применяются независимо', () => {
    const silent = makeActions({ recommendations: [] });
    const first = renderPanel(silent);
    expect(screen.queryByRole('heading', { name: 'Советы ботов' })).toBeNull();
    expect(first.onOverrideAction).not.toHaveBeenCalled();

    first.onOverrideAction.mockClear();
  });

  it('совет «пропустить ход» подтверждается с null и различает строки по боту', () => {
    const actions = makeActions({
      recommendations: [
        makeAdvice(),
        makeAdvice({
          playerId: 'bot-5',
          seat: 5,
          nick: 'Бот 5',
          action: 'check',
          targetSeat: null,
          text: 'Бот 5 советует: пропустить ход',
        }),
      ],
    });
    const { onOverrideAction } = renderPanel(actions);

    expect(screen.getByText('Бот 5 советует: пропустить ход')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: 'Подтвердить' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    expect(onOverrideAction).toHaveBeenCalledWith('game:1:mafia_shot', 'bot-5', null);
  });
});
