import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoomSummaryPayload } from '../src/api/protocol';
import { HistoryPanel } from '../src/components/HistoryPanel';

const START = 1_700_000_000_000;

function makeSummary(overrides: Partial<RoomSummaryPayload> = {}): RoomSummaryPayload {
  return {
    code: 'ABCDE',
    games: [
      {
        gameId: 'game-2',
        number: 2,
        winner: 'mafia',
        durationSec: 480,
        startedAt: START + 3_600_000,
        finishedAt: START + 3_600_480,
        roles: [
          {
            seat: 1,
            nick: 'Аня',
            role: 'mafia',
            alive: true,
            eliminatedAtRound: null,
            win: true,
          },
          {
            seat: 2,
            nick: 'Борис',
            role: 'sheriff',
            alive: false,
            eliminatedAtRound: 2,
            win: false,
          },
        ],
      },
      {
        gameId: 'game-1',
        number: 1,
        winner: 'city',
        durationSec: 305,
        startedAt: START,
        finishedAt: START + 305_000,
        roles: [
          {
            seat: 1,
            nick: 'Аня',
            role: 'civilian',
            alive: false,
            eliminatedAtRound: 1,
            win: true,
          },
          {
            seat: 2,
            nick: 'Борис',
            role: 'mafia',
            alive: false,
            eliminatedAtRound: 1,
            win: false,
          },
        ],
      },
    ],
    nicks: [
      {
        nick: 'аня',
        games: 2,
        wins: 2,
        asMafia: 1,
        asCity: 1,
        lastSeenAt: START + 3_600_480,
      },
      {
        nick: 'борис',
        games: 2,
        wins: 0,
        asMafia: 1,
        asCity: 1,
        lastSeenAt: START + 3_600_480,
      },
    ],
    ...overrides,
  };
}

describe('H-9 история комнаты', () => {
  it('без партий показывает пустое состояние и не рисует таблицы', async () => {
    render(
      <HistoryPanel
        code="ABCDE"
        loadSummary={vi.fn().mockResolvedValue(makeSummary({ games: [], nicks: [] }))}
      />,
    );

    expect(await screen.findByText(/Партий пока нет/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: /Партия/ })).toBeNull();
  });

  it('показывает список партий, свежую по умолчанию, роли и агрегат по никам', async () => {
    render(<HistoryPanel code="ABCDE" loadSummary={vi.fn().mockResolvedValue(makeSummary())} />);

    const latest = await screen.findByRole('button', { name: /Партия №2/ });
    expect(latest.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Партия №1/ }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByText('Победила мафия')).toBeTruthy();
    expect(screen.getByText(/Длительность: 8:00/)).toBeTruthy();

    const roles = screen.getByRole('list', { name: 'Роли партии №2' });
    expect(roles.textContent).toContain('№1');
    expect(roles.textContent).toContain('Аня');
    expect(roles.textContent).toContain('выжил · победа');
    expect(roles.textContent).toContain('выбыл в раунде 2');

    const table = screen.getByRole('table');
    expect(table.textContent).toContain('аня');
    expect(table.textContent).toContain('борис');
    const anyaRow = screen.getByRole('row', { name: /аня/ });
    expect(anyaRow.textContent).toContain('2');
  });

  it('переключает выбранную партию по клику', async () => {
    render(<HistoryPanel code="ABCDE" loadSummary={vi.fn().mockResolvedValue(makeSummary())} />);

    fireEvent.click(await screen.findByRole('button', { name: /Партия №1/ }));

    expect(screen.getByRole('button', { name: /Партия №1/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByText('Победил город')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Роли партии №1' }).textContent).toContain(
      'выбыл в раунде 1 · победа',
    );
  });

  it('ошибку загрузки показывает с кнопкой повтора', async () => {
    const loadSummary = vi
      .fn()
      .mockRejectedValueOnce(new Error('Нет связи с сервером'))
      .mockResolvedValue(makeSummary());

    render(<HistoryPanel code="ABCDE" loadSummary={loadSummary} />);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/Нет связи с сервером/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByRole('button', { name: /Партия №2/ })).toBeTruthy();
    expect(loadSummary).toHaveBeenCalledTimes(2);
  });

  it('перезагружает историю при смене refreshKey', async () => {
    const loadSummary = vi.fn().mockResolvedValue(makeSummary());
    const { rerender } = render(
      <HistoryPanel code="ABCDE" refreshKey="game-1" loadSummary={loadSummary} />,
    );
    await waitFor(() => expect(loadSummary).toHaveBeenCalledTimes(1));

    rerender(<HistoryPanel code="ABCDE" refreshKey="game-2" loadSummary={loadSummary} />);
    await waitFor(() => expect(loadSummary).toHaveBeenCalledTimes(2));
  });
});
