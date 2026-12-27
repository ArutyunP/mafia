import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  GameFinishedPayload,
  HostVoteBallot,
  VoteCastPayload,
  VoteResultPayload,
  VoteStatePayload,
} from '../src/api/protocol';
import {
  DayPanel,
  EliminatedPanel,
  VoteCastPanel,
  VoteResultPanel,
  VoteSpeechPanel,
  VoteWaitPanel,
} from '../src/components/DayVotePanels';
import { HostVotePanel } from '../src/components/HostVotePanel';
import { HostFinalPanel, PlayerFinalPanel } from '../src/components/FinalPanels';

function makeVoteState(overrides: Partial<VoteStatePayload> = {}): VoteStatePayload {
  return {
    roundNo: 1,
    candidates: null,
    seats: [1, 2, 3, 4, 5],
    voterSeats: [1, 2, 3, 4, 5],
    total: 5,
    votedCount: 0,
    deadlineAt: null,
    closed: false,
    ...overrides,
  };
}

function makeResult(overrides: Partial<VoteResultPayload> = {}): VoteResultPayload {
  return {
    roundNo: 1,
    eliminatedSeat: null,
    tallies: [],
    tie: false,
    revote: false,
    ...overrides,
  };
}

function makeFinished(overrides: Partial<GameFinishedPayload> = {}): GameFinishedPayload {
  return {
    winner: 'city',
    gameId: 'game-1',
    durationSec: 725,
    roles: [
      { seat: 1, nick: 'Аня', role: 'mafia', alive: false, eliminatedAtRound: 1 },
      { seat: 2, nick: 'Борис', role: 'sheriff', alive: true, eliminatedAtRound: null },
      { seat: 3, nick: 'Вера', role: 'civilian', alive: true, eliminatedAtRound: null },
    ],
    ...overrides,
  };
}

describe('P-8 день', () => {
  it('показывает итог ночи и напоминание своей роли', () => {
    render(
      <DayPanel
        roundNo={2}
        role="doctor"
        morning={{ killedSeat: 4, healed: false }}
        speakerSeat={2}
      />,
    );
    expect(screen.getByText('День 2')).toBeTruthy();
    expect(screen.getByText('Этой ночью погиб игрок №4.')).toBeTruthy();
    expect(screen.getByText('Доктор')).toBeTruthy();
    expect(screen.getByText(/себя тоже можно/)).toBeTruthy();
    expect(screen.getByText('Говорит игрок №2')).toBeTruthy();
  });

  it('без потерь пишет, что никто не погиб', () => {
    render(
      <DayPanel
        roundNo={1}
        role="civilian"
        morning={{ killedSeat: null, healed: false }}
        speakerSeat={null}
      />,
    );
    expect(screen.getByText('Этой ночью никто не погиб.')).toBeTruthy();
    expect(screen.queryByText(/Говорит игрок/)).toBeNull();
  });
});

describe('P-9 ожидание голосования', () => {
  it('в режиме ведущего не показывает счётчик и не даёт кнопок', () => {
    render(<VoteWaitPanel roundNo={1} />);
    expect(screen.getByText(/Ведущий собирает голоса/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('в режиме телефонов показывает только «X из Y»', () => {
    render(<VoteWaitPanel roundNo={2} progress={{ voted: 2, total: 5 }} />);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText(/из 5/)).toBeTruthy();
    expect(screen.queryByText(/Ещё не голосовали/)).toBeNull();
  });
});

describe('P-9 голосование с телефона', () => {
  function renderCast(overrides: Partial<Parameters<typeof VoteCastPanel>[0]> = {}) {
    const onCast = vi.fn();
    const accepted: VoteCastPayload | null = null;
    render(
      <VoteCastPanel
        roundNo={1}
        mySeat={2}
        seats={[1, 2, 3, 4, 5]}
        deadlineAt={null}
        highlight
        busy={false}
        voted={false}
        accepted={accepted}
        progress={{ voted: 1, total: 5 }}
        onCast={onCast}
        {...overrides}
      />,
    );
    return onCast;
  }

  it('показывает кнопки только с номерами и без своего места', () => {
    renderCast();
    expect(screen.getByText('Ваш голос')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Голосовать против игрока №1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /игрока №2/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Голосовать против игрока №4' })).toBeTruthy();
    expect(screen.getByText(/Проголосовали:/)).toBeTruthy();
  });

  it('в удалённой игре подписывает номер ником (UI-5)', () => {
    renderCast({ nickBySeat: { '1': 'Аня', '3': 'Вера' } });

    expect(screen.getByText('Аня')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Голосовать против игрока №3 (Вера)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Голосовать против игрока №4' })).toBeTruthy();
  });

  it('отправляет голос только после второго касания', () => {
    const onCast = renderCast();
    fireEvent.click(screen.getByRole('button', { name: 'Голосовать против игрока №3' }));
    expect(onCast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить голос' }));
    expect(onCast).toHaveBeenCalledWith(3, false);
  });

  it('воздержание тоже подтверждается отдельно', () => {
    const onCast = renderCast();
    fireEvent.click(screen.getByRole('button', { name: 'Воздержаться' }));
    expect(onCast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить голос' }));
    expect(onCast).toHaveBeenCalledWith(null, true);
  });

  it('после принятого голоса показывает выбор и убирает кнопки', () => {
    renderCast({
      voted: true,
      accepted: { roundNo: 1, targetSeat: 3, abstain: false },
    });
    expect(screen.getByText('Ваш голос принят: №3.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Голосовать против/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Подтвердить голос' })).toBeNull();
  });

  it('при восстановлении без деталей пишет «голос принят» без номера', () => {
    renderCast({ voted: true, accepted: null });
    expect(screen.getByText('Ваш голос принят.')).toBeTruthy();
  });

  it('в переголосовании оставляет только лидеров', () => {
    renderCast({ roundNo: 2, revote: true, seats: [2, 4], mySeat: 2 });
    expect(screen.getByText('Переголосование')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Голосовать против игрока №4' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Голосовать против игрока №2' })).toBeNull();
    expect(screen.getByText(/Выбрать можно только лидеров первого тура/)).toBeTruthy();
  });

  it('показывает обратный отсчёт тура', () => {
    renderCast({ deadlineAt: Date.now() + 30_000 });
    expect(screen.getByRole('timer').textContent).toMatch(/Осталось: \d+ с/);
  });
});

describe('итог голосования для игрока', () => {
  it('выводит только итоги по местам и изгнанного', () => {
    render(
      <VoteResultPanel
        result={makeResult({
          eliminatedSeat: 3,
          tallies: [
            { seat: 3, count: 3 },
            { seat: 1, count: 1 },
          ],
        })}
      />,
    );
    expect(screen.getByText('Итог голосования')).toBeTruthy();
    expect(screen.getByText('3 голосов')).toBeTruthy();
    expect(screen.getByText('Изгнан игрок №3.')).toBeTruthy();
    expect(screen.queryByText(/за кого/)).toBeNull();
  });

  it('при равенстве объявляет переголосование', () => {
    render(<VoteResultPanel result={makeResult({ tie: true, revote: true })} />);
    expect(screen.getByText('Равенство голосов')).toBeTruthy();
    expect(screen.getByText(/переголосование только среди лидеров/)).toBeTruthy();
    expect(screen.getByText('Голосов не подано.')).toBeTruthy();
  });

  it('при повторном равенстве пишет, что никто не изгнан', () => {
    render(<VoteResultPanel result={makeResult({ roundNo: 2, tie: true, revote: false })} />);
    expect(screen.getByText('Никто не изгнан.')).toBeTruthy();
  });
});

describe('P-10 выбывший', () => {
  it('называет причину и показывает только свою роль', () => {
    render(<EliminatedPanel eliminated={{ seat: 2, cause: 'vote', roundNo: 1, role: 'don' }} />);
    expect(screen.getByText('Город изгнал вас голосованием.')).toBeTruthy();
    expect(screen.getByText('Дон')).toBeTruthy();
    expect(screen.getByText(/Роли живых игроков/)).toBeTruthy();
  });

  it('без разрешения ведущего не раскрывает роль', () => {
    render(<EliminatedPanel eliminated={{ seat: 2, cause: 'night', roundNo: 2 }} />);
    expect(screen.getByText('Вас не стало этой ночью.')).toBeTruthy();
    expect(screen.queryByText(/Ваша роль/)).toBeNull();
  });
});

describe('H-6 пульт ведущего: голосование', () => {
  it('в режиме ведущего собирает голоса по номерам и отправляет бюллетени', () => {
    const onHostVote = vi.fn();
    const state = makeVoteState({
      seats: [1, 2, 3],
      voterSeats: [1, 2, 3],
      total: 3,
      notVotedSeats: [1, 2, 3],
    });
    render(
      <HostVotePanel
        votingMode="host"
        state={state}
        result={null}
        busy={false}
        onHostVote={onHostVote}
        onCloseVote={() => {}}
      />,
    );

    expect(screen.getByText('Ввод голосов')).toBeTruthy();
    expect(screen.getAllByRole('combobox')).toHaveLength(3);

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: '2' } });
    fireEvent.change(selects[1]!, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подвести итог' }));

    expect(onHostVote).toHaveBeenCalledTimes(1);
    const [roundNo, ballots] = onHostVote.mock.calls[0] as [number, HostVoteBallot[]];
    expect(roundNo).toBe(1);
    expect(ballots).toEqual([
      { voterSeat: 1, targetSeat: 2 },
      { voterSeat: 2, targetSeat: 3 },
      { voterSeat: 3, targetSeat: null },
    ]);
  });

  it('в переголосовании предлагает только лидеров', () => {
    render(
      <HostVotePanel
        votingMode="host"
        state={makeVoteState({
          roundNo: 2,
          candidates: [2, 4],
          seats: [2, 4],
          voterSeats: [2, 4],
          total: 2,
        })}
        result={makeResult({ tie: true, revote: true })}
        busy={false}
        onHostVote={() => {}}
        onCloseVote={() => {}}
      />,
    );
    expect(screen.getByText('Переголосование')).toBeTruthy();
    const selects = screen.getAllByRole('combobox');
    const options = Array.from(selects[0]!.querySelectorAll('option')).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(['воздержаться', '№4']);
    expect(screen.getByRole('button', { name: 'Итог переголосования' })).toBeTruthy();
  });

  it('в режиме телефонов показывает прогресс и не голосует за игроков', () => {
    const onCloseVote = vi.fn();
    render(
      <HostVotePanel
        votingMode="app"
        state={makeVoteState({
          votedCount: 2,
          notVotedSeats: [3, 4, 5],
          deadlineAt: Date.now() + 20_000,
        })}
        result={null}
        busy={false}
        onHostVote={() => {}}
        onCloseVote={onCloseVote}
      />,
    );
    expect(screen.getByText(/Ещё не голосовали: №3, №4, №5/)).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toMatch(/Осталось: \d+ с/);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть голосование' }));
    expect(onCloseVote).toHaveBeenCalledWith(1);
  });

  it('после закрытия в режиме телефонов показывает итог', () => {
    render(
      <HostVotePanel
        votingMode="app"
        state={makeVoteState({ closed: true, votedCount: 5, notVotedSeats: [] })}
        result={makeResult({ eliminatedSeat: 2, tallies: [{ seat: 2, count: 3 }] })}
        busy={false}
        onHostVote={() => {}}
        onCloseVote={() => {}}
      />,
    );
    expect(screen.getByText('Итог тура 1')).toBeTruthy();
    expect(screen.getByText('Изгнан игрок №2.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Закрыть голосование' })).toBeNull();
  });
});

describe('P-9 оправдательные речи после равенства', () => {
  it('говорящий кандидат видит свой экран, остальные — подсказку', () => {
    const speech = {
      roundNo: 2,
      candidates: [1, 4],
      speakerSeat: 4,
      speakerIndex: 1,
      total: 2,
      deadlineAt: Date.now() + 25_000,
      durationSec: 30,
      nickBySeat: { '1': 'Аня', '4': 'Борис' },
    };
    const { rerender } = render(<VoteSpeechPanel speech={speech} mySeat={4} />);
    expect(screen.getByText('Ваша оправдательная речь')).toBeTruthy();
    expect(screen.getByText(/Говорит игрок №4 — Борис/)).toBeTruthy();
    expect(screen.getByText(/Осталось: \d+ с/)).toBeTruthy();
    expect(screen.getByText('выступил')).toBeTruthy();
    expect(screen.getByText('говорит')).toBeTruthy();

    rerender(<VoteSpeechPanel speech={speech} mySeat={2} />);
    expect(screen.getByText('Слово кандидату')).toBeTruthy();
    expect(screen.getByText(/переголосование только среди них/)).toBeTruthy();
  });
});

describe('финальные экраны H-8 и P-11', () => {
  it('ведущий видит победителя, длительность и все роли', () => {
    render(<HostFinalPanel finished={makeFinished()} />);
    expect(screen.getByText('Победил город')).toBeTruthy();
    expect(screen.getByText('Длительность: 12:05')).toBeTruthy();
    expect(screen.getByText('Мафия')).toBeTruthy();
    expect(screen.getByText('выбыл в раунде 1')).toBeTruthy();
    expect(screen.getAllByText('выжил')).toHaveLength(2);
  });

  it('игрок видит свою роль и свою строку выделенной', () => {
    render(<PlayerFinalPanel finished={makeFinished()} mySeat={2} />);
    expect(screen.getByText('Победил город')).toBeTruthy();
    expect(screen.getByText('Вы были:')).toBeTruthy();
    expect(screen.getAllByText('Шериф')).toHaveLength(2);
    const mine = screen.getByText('Борис').closest('li');
    expect(mine?.className).toContain('is-me');
  });

  it('партия прервана подписана отдельно', () => {
    render(<HostFinalPanel finished={makeFinished({ winner: 'aborted', durationSec: 5 })} />);
    expect(screen.getByText('Партия прервана')).toBeTruthy();
    expect(screen.getByText('Длительность: 0:05')).toBeTruthy();
  });
});
