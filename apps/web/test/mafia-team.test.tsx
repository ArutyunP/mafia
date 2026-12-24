import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeammateView } from '../src/api/protocol';
import { MafiaTeamScreen } from '../src/components/MafiaTeam';

const teammates: TeammateView[] = [
  { seat: 1, nick: 'Аня', isDon: false },
  { seat: 2, nick: 'Боря', isDon: true },
];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('экран «свои»', () => {
  it('не показывается мирным ролям', () => {
    const { container } = render(
      <MafiaTeamScreen role="civilian" teammates={teammates} deadlineAt={null} selfSeat={1} />,
    );
    expect(container.innerHTML).toBe('');
    expect(screen.queryByText('Свои')).toBeNull();
  });

  it('мафии показывает места, ники и метку дона после удержания', async () => {
    render(
      <MafiaTeamScreen role="mafia" teammates={teammates} deadlineAt={null} selfSeat={1} />,
    );
    expect(screen.queryByText('Аня')).toBeNull();

    fireEvent.pointerDown(screen.getByRole('button', { name: /удерживайте/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(screen.getByText('Аня')).toBeTruthy();
    expect(screen.getByText('Боря')).toBeTruthy();
    expect(screen.getByText('дон')).toBeTruthy();
    expect(screen.getByText('вы')).toBeTruthy();
  });

  it('скрывает «своих» по дедлайну фазы', async () => {
    const deadlineAt = Date.now() + 5000;
    render(
      <MafiaTeamScreen role="don" teammates={teammates} deadlineAt={deadlineAt} selfSeat={2} />,
    );

    fireEvent.pointerDown(screen.getByRole('button', { name: /удерживайте/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(screen.getByText('Аня')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText('Аня')).toBeNull();
  });
});
