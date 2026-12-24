import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Composition } from '../src/api/protocol';
import { CompositionEditor } from '../src/components/CompositionEditor';

const custom: Composition = { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 3 };

function renderEditor(overrides: Partial<ComponentProps<typeof CompositionEditor>> = {}) {
  const onSave = vi.fn();
  render(
    <CompositionEditor
      playerCount={8}
      composition={custom}
      saving={false}
      onSave={onSave}
      {...overrides}
    />,
  );
  return { onSave };
}

describe('редактор состава H-10', () => {
  it('показывает значения состава на сервере', () => {
    renderEditor();
    expect((screen.getByRole('spinbutton', { name: 'Мафия (включая дона)' }) as HTMLInputElement).value).toBe('3');
    expect((screen.getByRole('spinbutton', { name: 'Дон' }) as HTMLInputElement).value).toBe('1');
    expect(screen.getByText('Сумма: 8 из 8')).toBeTruthy();
    expect(screen.getByText('ручной')).toBeTruthy();
  });

  it('сброс к формуле подставляет состав по N и не сохраняет сразу', () => {
    const { onSave } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить к формуле' }));

    expect((screen.getByRole('spinbutton', { name: 'Мафия (включая дона)' }) as HTMLInputElement).value).toBe('2');
    expect((screen.getByRole('spinbutton', { name: 'Дон' }) as HTMLInputElement).value).toBe('0');
    expect((screen.getByRole('spinbutton', { name: 'Мирные' }) as HTMLInputElement).value).toBe('4');
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Изменения вступят в силу после «Сохранить состав».')).toBeTruthy();
  });

  it('показывает ошибку суммы и блокирует сохранение', () => {
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Меньше: Мирные' }));

    expect(screen.getByText(/Сумма ролей должна быть равна числу игроков/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Сохранить состав' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it('сохраняет валидную правку через onSave', () => {
    const { onSave } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Меньше: Дон' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить состав' }));

    expect(onSave).toHaveBeenCalledWith({ mafia: 3, don: 0, sheriff: 1, doctor: 1, civilian: 3 });
  });

  it('предупреждает о перекосе баланса, не блокируя сохранение', () => {
    renderEditor({
      playerCount: 10,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 7 },
    });
    expect(screen.getByText(/Дисбаланс состава/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Состав сохранён' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Меньше: Доктор' }));
    fireEvent.click(screen.getByRole('button', { name: 'Больше: Мирные' }));
    expect((screen.getByRole('button', { name: 'Сохранить состав' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
