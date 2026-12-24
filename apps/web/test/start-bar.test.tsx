import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Composition, PlayerView } from '../src/api/protocol';
import { StartBar } from '../src/components/StartBar';

const validSix: Composition = { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 };

function players(count: number): PlayerView[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    nick: `Игрок ${index + 1}`,
    seat: index + 1,
    connected: true,
  }));
}

function renderBar(overrides: Partial<ComponentProps<typeof StartBar>> = {}) {
  const onStart = vi.fn();
  render(
    <StartBar
      playerCount={6}
      composition={validSix}
      connected
      starting={false}
      onStart={onStart}
      {...overrides}
    />,
  );
  return { onStart };
}

describe('кнопка «Начать игру»', () => {
  it('активна при шести игроках, верном составе и связи', () => {
    const { onStart } = renderBar();
    const button = screen.getByRole('button', { name: 'Начать игру' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('заблокирована при недоборе и объясняет причину', () => {
    renderBar({
      playerCount: 4,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 1, civilian: 2 },
    });
    const button = screen.getByRole('button', { name: 'Начать игру' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Нужно минимум 5 игроков/)).toBeTruthy();
  });

  it('заблокирована без соединения', () => {
    renderBar({ connected: false });
    const button = screen.getByRole('button', { name: 'Начать игру' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Нет соединения с сервером/)).toBeTruthy();
  });

  it('заблокирована при неверном составе', () => {
    renderBar({ composition: { ...validSix, civilian: 4 } });
    const button = screen.getByRole('button', { name: 'Начать игру' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Состав не подходит/)).toBeTruthy();
  });

  it('заблокирована при более чем 20 игроках', () => {
    renderBar({ playerCount: players(21).length });
    const button = screen.getByRole('button', { name: 'Начать игру' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Максимум 20 игроков/)).toBeTruthy();
  });

  it('во время старта показывает «Начинаем…»', () => {
    renderBar({ starting: true });
    const button = screen.getByRole('button', { name: 'Начинаем…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
