import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerEntry } from '../src/components/PlayerEntry';

function renderEntry(overrides: Partial<ComponentProps<typeof PlayerEntry>> = {}) {
  const onSubmit = vi.fn();
  const props: ComponentProps<typeof PlayerEntry> = {
    busy: false,
    error: null,
    onSubmit,
    ...overrides,
  };
  render(<PlayerEntry {...props} />);
  return { onSubmit };
}

describe('форма входа игрока P-1', () => {
  it('не отправляет пустые поля и показывает обе ошибки', () => {
    const { onSubmit } = renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Войти в игру' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Введите код комнаты')).toBeTruthy();
    expect(screen.getByText('Введите ник')).toBeTruthy();
  });

  it('отклоняет короткий код комнаты', () => {
    const { onSubmit } = renderEntry();
    fireEvent.change(screen.getByLabelText('Код комнаты'), { target: { value: 'AB' } });
    fireEvent.change(screen.getByLabelText(/^Ник/), { target: { value: 'Аня' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти в игру' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Код состоит из 5–6 символов/)).toBeTruthy();
  });

  it('нормализует код и обрезает ник при отправке', () => {
    const { onSubmit } = renderEntry();
    fireEvent.change(screen.getByLabelText('Код комнаты'), { target: { value: 'abc234' } });
    fireEvent.change(screen.getByLabelText(/^Ник/), { target: { value: '  Аня  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти в игру' }));

    expect(onSubmit).toHaveBeenCalledWith('ABC234', 'Аня');
  });

  it('подставляет код из ссылки и последний ник', () => {
    renderEntry({ initialCode: 'QWE345', initialNick: 'Боря' });

    expect((screen.getByLabelText('Код комнаты') as HTMLInputElement).value).toBe('QWE345');
    expect((screen.getByLabelText(/^Ник/) as HTMLInputElement).value).toBe('Боря');
  });

  it('показывает ошибку сервера', () => {
    renderEntry({ error: { code: 'E_BAD_CODE', message: 'нет комнаты' } });
    expect(screen.getByRole('alert').textContent).toContain('Комната не найдена');
  });

  it('блокирует кнопку во время входа', () => {
    renderEntry({ busy: true });
    const button = screen.getByRole('button', { name: 'Входим…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
