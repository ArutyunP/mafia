import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Settings } from '../src/api/protocol';
import { SettingsPanel } from '../src/components/SettingsPanel';

const base: Settings = {
  playMode: 'local',
  votingMode: 'host',
  dayTimerSec: 0,
  revealEliminatedRole: false,
  highlightAction: true,
  vibration: false,
};

function renderPanel(settings: Settings, overrides: Partial<ComponentProps<typeof SettingsPanel>> = {}) {
  const onChange = vi.fn();
  render(<SettingsPanel settings={settings} saving={false} onChange={onChange} {...overrides} />);
  return { onChange };
}

describe('панель настроек H-10', () => {
  it('в удалённой игре голосование ведущим заблокировано', () => {
    renderPanel({ ...base, playMode: 'remote', votingMode: 'app' });

    const hostVote = screen.getByRole('radio', { name: /Считает и вводит ведущий/ }) as HTMLInputElement;
    const appVote = screen.getByRole('radio', { name: /Голосуют с телефонов/ }) as HTMLInputElement;
    expect(hostVote.disabled).toBe(true);
    expect(appVote.checked).toBe(true);
    expect(screen.getByText(/режим зафиксирован/)).toBeTruthy();
  });

  it('включение таймера отправляет 60 секунд', () => {
    const { onChange } = renderPanel(base);
    fireEvent.click(screen.getByRole('checkbox', { name: /Ограничивать речь по времени/ }));
    expect(onChange).toHaveBeenCalledWith({ dayTimerSec: 60 });
  });

  it('выключение таймера отправляет 0', () => {
    const { onChange } = renderPanel({ ...base, dayTimerSec: 90 });
    fireEvent.click(screen.getByRole('checkbox', { name: /Ограничивать речь по времени/ }));
    expect(onChange).toHaveBeenCalledWith({ dayTimerSec: 0 });
  });

  it('показывает поле секунд только при включённом таймере', () => {
    renderPanel({ ...base, dayTimerSec: 90 });
    expect((screen.getByRole('spinbutton', { name: 'Секунд на игрока' }) as HTMLInputElement).value).toBe('90');
  });

  it('флаг раскрытия роли выбывших уходит в onChange', () => {
    const { onChange } = renderPanel(base);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Раскрывать роль выбывших' }));
    expect(onChange).toHaveBeenCalledWith({ revealEliminatedRole: true });
  });

  it('во время сохранения все поля заблокированы', () => {
    renderPanel(base, { saving: true });
    const local = screen.getByRole('radio', { name: /В одном помещении/ }) as HTMLInputElement;
    const fieldset = local.closest('fieldset');
    expect(fieldset?.disabled).toBe(true);
  });
});
