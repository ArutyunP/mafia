import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CardPanel } from '../src/components/CardPanel';

function renderPanel(overrides: Partial<Parameters<typeof CardPanel>[0]> = {}) {
  const onReveal = vi.fn(async () => true);
  const onRequest = vi.fn();
  render(
    <CardPanel
      role="mafia"
      roleName="Мафия"
      seat={3}
      nick="Вера"
      views={1}
      limit={3}
      granted={false}
      pending={false}
      denied={false}
      retryAfterMs={0}
      requesting={false}
      onReveal={onReveal}
      onRequest={onRequest}
      {...overrides}
    />,
  );
  return { onReveal, onRequest };
}

describe('панель карты: повторы и разрешения', () => {
  it('первый показ доступен без запроса', () => {
    renderPanel({ views: 0 });
    expect(screen.getByRole('button', { name: /удерживайте/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /попросить карту/i })).toBeNull();
  });

  it('после запроса показывает состояние «ждём ведущего»', () => {
    renderPanel({ pending: true });
    expect(screen.getAllByText(/Ждём ведущего/).length).toBeGreaterThan(0);
    const button = screen.getByRole('button', { name: /Ждём ведущего/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('кнопка «Попросить карту ещё раз» отправляет запрос', () => {
    const { onRequest } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Попросить карту ещё раз' }));
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  it('после разрешения ведущего карту можно открыть повторно', () => {
    renderPanel({ granted: true });
    expect(screen.getByRole('button', { name: /удерживайте/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /попросить карту/i })).toBeNull();
  });

  it('после отказа ведущего сообщает об этом', () => {
    renderPanel({ denied: true });
    expect(screen.getAllByText(/Ведущий не разрешил/).length).toBeGreaterThan(0);
  });

  it('при достижении лимита просит больше не запрашивать', () => {
    renderPanel({ views: 3 });
    expect(screen.getAllByText(/Лимит показов исчерпан/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /попросить карту/i })).toBeNull();
  });
});
