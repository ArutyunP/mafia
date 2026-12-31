import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoleCard } from '../src/components/RoleCard';

function renderCard(allow = true) {
  const onReveal = vi.fn<(holdMs: number) => Promise<boolean>>(async () => allow);
  render(<RoleCard role="mafia" roleName="Мафия" seat={2} nick="Аня" onReveal={onReveal} />);
  return { onReveal, button: screen.getByRole('button', { name: /нажмите, чтобы увидеть роль/i }) };
}

async function openCard(button: HTMLElement) {
  fireEvent.click(button);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('карта роли: нажатие и скрытие', () => {
  it('открывает карту одним нажатием и показывает памятку', async () => {
    const { button, onReveal } = renderCard();
    await openCard(button);
    expect(onReveal).toHaveBeenCalledTimes(1);
    // Этап 1.3.1: название роли не дублируется подписью на карточке.
    expect(screen.queryByText('Мафия')).toBeNull();
    expect(screen.getByRole('group', { name: 'Ваша роль: Мафия' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Как играть за эту роль?' }));
    expect(screen.getByRole('region', { name: 'Памятка по роли' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /скрыть карту/i }));
    expect(screen.queryByRole('region', { name: 'Памятка по роли' })).toBeNull();
  });

  it('закрывается через 10 секунд', async () => {
    const { button } = renderCard();
    await openCard(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(9999); });
    expect(screen.getByRole('group', { name: 'Ваша роль: Мафия' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.queryByRole('group', { name: 'Ваша роль: Мафия' })).toBeNull();
  });

  it('скрывается при сворачивании вкладки', async () => {
    const { button } = renderCard();
    await openCard(button);
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.queryByRole('group', { name: 'Ваша роль: Мафия' })).toBeNull();
  });

  it('не показывает карту при отказе', async () => {
    const { button, onReveal } = renderCard(false);
    await openCard(button);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('group', { name: 'Ваша роль: Мафия' })).toBeNull();
  });
});
