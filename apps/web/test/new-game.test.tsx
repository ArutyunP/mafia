import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GameFinishedPayload } from '../src/api/protocol';
import { HostFinalPanel } from '../src/components/FinalPanels';

function makeFinished(overrides: Partial<GameFinishedPayload> = {}): GameFinishedPayload {
  return {
    winner: 'city',
    gameId: 'game-1',
    durationSec: 725,
    roles: [
      { seat: 1, nick: 'Аня', role: 'mafia', alive: false, eliminatedAtRound: 1 },
      { seat: 2, nick: 'Борис', role: 'sheriff', alive: true, eliminatedAtRound: null },
    ],
    ...overrides,
  };
}

describe('H-8 → H-2: новая партия в той же комнате (шаг 9)', () => {
  it('кнопка «Новая партия» подтверждает итоги', () => {
    const onNewGame = vi.fn();
    render(<HostFinalPanel finished={makeFinished()} onNewGame={onNewGame} />);

    expect(screen.getByText(/Игроки и места сохранятся/)).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Новая партия' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onNewGame).toHaveBeenCalledTimes(1);
  });

  it('во время запроса кнопка блокируется и объясняет ожидание', () => {
    const onNewGame = vi.fn();
    render(<HostFinalPanel finished={makeFinished()} onNewGame={onNewGame} newGameBusy />);

    const button = screen.getByRole('button', {
      name: 'Возвращаемся в лобби…',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onNewGame).not.toHaveBeenCalled();
  });

  it('без обработчика кнопки нет', () => {
    render(<HostFinalPanel finished={makeFinished()} />);
    expect(screen.queryByRole('button', { name: /Новая партия/ })).toBeNull();
  });
});
