import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { DayTimerPayload } from '../src/api/protocol';
import { HostDayTimerPanel } from '../src/components/HostDayTimerPanel';
import { SoundPanel } from '../src/components/SoundPanel';

function makeTimer(overrides: Partial<DayTimerPayload> = {}): DayTimerPayload {
  return {
    speakerSeat: 2,
    endsAt: Date.now() + 30_000,
    paused: false,
    expired: false,
    durationSec: 60,
    ...overrides,
  };
}

function renderTimer(overrides: {
  timer?: DayTimerPayload | null;
  dayTimerSec?: number;
  speakerNick?: string | null;
  paused?: boolean;
} = {}) {
  const props = {
    timer: overrides.timer ?? null,
    dayTimerSec: overrides.dayTimerSec ?? 60,
    speakerNick: overrides.speakerNick ?? null,
    paused: overrides.paused ?? false,
    busy: false,
    onStart: () => {},
    onStop: () => {},
  };
  return render(<HostDayTimerPanel {...props} />);
}

describe('H-7 таймер речи', () => {
  it('при выключенном таймере объясняет, что слово передаёт ведущий', () => {
    renderTimer({ dayTimerSec: 0 });

    expect(screen.getByText(/Таймер выключен/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('без говорящего предлагает нажать «Следующий»', () => {
    renderTimer();

    expect(screen.getByText(/Слово никому не передано/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Следующий' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Стоп' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('показывает номер, ник и обратный отсчёт', () => {
    renderTimer({ timer: makeTimer(), speakerNick: 'Борис' });

    expect(screen.getByText(/Говорит/)).toBeTruthy();
    expect(screen.getByText('№2')).toBeTruthy();
    expect(screen.getByText(/Борис/)).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toMatch(/^0:[23]\d$/);
  });

  it('истёкший таймер просит передать слово дальше', () => {
    renderTimer({
      timer: makeTimer({ endsAt: Date.now() - 1000, expired: true }),
    });

    expect(screen.getByText('Время вышло. Передайте слово дальше.')).toBeTruthy();
    expect(screen.queryByRole('timer')).toBeNull();
    expect((screen.getByRole('button', { name: 'Следующий' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('на паузе партии сообщает, что таймер остановлен', () => {
    renderTimer({ timer: makeTimer({ paused: true }), paused: true });

    expect(screen.getByText(/Партия на паузе/)).toBeTruthy();
    expect(screen.queryByRole('timer')).toBeNull();
  });
});

describe('H-11 звук', () => {
  it('без Web Audio честно предупреждает и не предлагает кнопок', () => {
    // jsdom не реализует AudioContext, поэтому движок считает звук неподдерживаемым.
    render(<SoundPanel />);

    expect(screen.getByText(/Браузер не поддерживает звук/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
