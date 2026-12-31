import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CardPanel } from '../src/components/CardPanel';

function renderPanel(overrides: Partial<Parameters<typeof CardPanel>[0]> = {}) {
  const onReveal = vi.fn(async () => true);
  render(
    <CardPanel
      role="mafia"
      roleName="Мафия"
      seat={3}
      nick="Вера"
      views={0}
      onReveal={onReveal}
      {...overrides}
    />,
  );
  return { onReveal };
}

describe('панель карты: открытие без лимитов (этап 1.3.1)', () => {
  it('первый показ доступен без запроса', () => {
    renderPanel({ views: 0 });
    fireEvent.click(screen.getByRole('button', { name: /нажмите, чтобы увидеть роль/i }));
    expect(screen.getByRole('button', { name: /нажмите, чтобы увидеть роль/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /попросить карту/i })).toBeNull();
  });

  it('после нескольких показов карту всё равно можно открыть', () => {
    renderPanel({ views: 5 });
    const button = screen.getByRole('button', { name: /нажмите, чтобы увидеть роль/i });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: /попросить карту/i })).toBeNull();
    expect(screen.queryByText(/Лимит показов/)).toBeNull();
  });

  it('показывает счётчик просмотров без ограничения', () => {
    renderPanel({ views: 7 });
    expect(screen.getByText('Просмотров карты: 7')).toBeTruthy();
  });
});
