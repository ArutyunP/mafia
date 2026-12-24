import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoleCard } from '../src/components/RoleCard';

function renderCard(allow = true) {
  const onReveal = vi.fn<(holdMs: number) => Promise<boolean>>(async () => allow);
  render(
    <RoleCard
      role="mafia"
      roleName="Мафия"
      canReveal
      seat={2}
      nick="Аня"
      onReveal={onReveal}
    />,
  );
  return { onReveal, button: screen.getByRole('button', { name: /удерживайте/i }) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('карта роли: удержание и скрытие', () => {
  it('не открывает карту при удержании меньше 800 мс', async () => {
    const { onReveal, button } = renderCard();
    fireEvent.pointerDown(button);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });

    expect(onReveal).not.toHaveBeenCalled();
    expect(screen.queryByText('Мафия')).toBeNull();
  });

  it('открывает карту после 800 мс и передаёт время удержания', async () => {
    const { onReveal, button } = renderCard();
    fireEvent.pointerDown(button);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(onReveal.mock.calls[0]![0]).toBeGreaterThanOrEqual(800);
    expect(screen.getByText('Мафия')).toBeTruthy();
  });

  it('скрывает карту сама через 20 секунд', async () => {
    const { button } = renderCard();
    fireEvent.pointerDown(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(screen.getByText('Мафия')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(screen.queryByText('Мафия')).toBeNull();
  });

  it('скрывает карту при сворачивании вкладки', async () => {
    const { button } = renderCard();
    fireEvent.pointerDown(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(screen.getByText('Мафия')).toBeTruthy();

    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(screen.queryByText('Мафия')).toBeNull();
  });

  it('отменяет открытие, если палец ушёл раньше 800 мс', async () => {
    const { onReveal, button } = renderCard();
    fireEvent.pointerDown(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    fireEvent.pointerLeave(button);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(onReveal).not.toHaveBeenCalled();
    expect(screen.queryByText('Мафия')).toBeNull();
  });

  it('не показывает карту, если сервер отказал', async () => {
    const { onReveal, button } = renderCard(false);
    fireEvent.pointerDown(button);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Мафия')).toBeNull();
  });
});
