import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponsiveDisclosure } from '../src/components/ResponsiveDisclosure';

describe('мобильные секции', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('сворачивает секцию на телефоне и сохраняет введённое значение', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    render(
      <ResponsiveDisclosure title="Настройки">
        <input aria-label="Значение" defaultValue="1" />
      </ResponsiveDisclosure>,
    );
    const summary = screen.getByText('Настройки');
    const details = summary.parentElement as HTMLDetailsElement;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    fireEvent.change(screen.getByLabelText('Значение'), { target: { value: '2' } });
    fireEvent.click(summary);
    fireEvent.click(summary);
    expect((screen.getByLabelText('Значение') as HTMLInputElement).value).toBe('2');
  });
});
