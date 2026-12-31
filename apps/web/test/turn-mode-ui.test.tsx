import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatPhrasePanel } from '../src/components/ChatPhrasePanel';
import { GreetingPanel } from '../src/components/GreetingPanel';
import { DayPanel, EliminatedPanel } from '../src/components/DayVotePanels';
import type { DayTurnPayload, GreetingTurnPayload } from '../src/api/protocol';

describe('Этап 1.3: фразы чата комнаты (Д-8, Д-9)', () => {
  it('отправляет общеигровую ролевую фразу без цели', () => {
    const onSend = vi.fn();
    render(<ChatPhrasePanel mySeat={1} aliveSeats={[1, 2, 3]} onSend={onSend} />);
    expect(screen.getByRole('tab', { name: 'Оправдательные' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Утверждающие' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Утверждающие' }));
    fireEvent.click(screen.getByRole('button', { name: 'Я шериф' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сказать в чат' }));
    expect(onSend).toHaveBeenCalledWith('a_claim_sheriff', null);
    expect(screen.getByText(/Сказано: «Я шериф.»/)).toBeTruthy();
  });

  it('для аналитической фразы требует выбрать игрока и подставляет его номер', () => {
    const onSend = vi.fn();
    render(
      <ChatPhrasePanel
        mySeat={1}
        aliveSeats={[1, 2, 6]}
        nickBySeat={{ '6': 'Ника' }}
        onSend={onSend}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Аналитические' }));
    fireEvent.click(screen.getByRole('button', { name: 'Похоже, игрок — мафия' }));
    // Пока цель не выбрана, отправить нельзя.
    expect((screen.getByRole('button', { name: 'Сказать в чат' }) as HTMLButtonElement).disabled).toBe(true);
    // Свой номер не предлагается.
    expect(screen.queryByRole('button', { name: 'Игрок №1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Игрок №6 (Ника)' }));
    expect(screen.getByText(/игрок №6 — мафия/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сказать в чат' }));
    expect(onSend).toHaveBeenCalledWith('an_suspicious', 6);
  });
});

describe('Этап 1.3: знакомство по очереди (Д-1…Д-3)', () => {
  const intro = (overrides: Partial<GreetingTurnPayload> = {}): GreetingTurnPayload => ({
    roundNo: 0,
    mode: 'intro',
    speakers: [1, 2, 3, 4, 5],
    speakerSeat: 1,
    speakerNick: 'Аня',
    index: 0,
    total: 5,
    deadlineAt: null,
    ...overrides,
  });

  it('показывает свой ход, чужой ход и кнопочные состояния', () => {
    const { rerender } = render(<GreetingPanel seat={1} nick="Аня" turn={intro()} />);
    expect(screen.getByText('Ваше представление')).toBeTruthy();
    expect(screen.getByText(/Говорит игрок №1 — Аня/)).toBeTruthy();
    expect(screen.getByText(/1 из 5/)).toBeTruthy();

    rerender(<GreetingPanel seat={3} nick="Вова" turn={intro({ speakerSeat: 1, speakerNick: 'Аня' })} />);
    expect(screen.getByText('Представляется игрок')).toBeTruthy();

    rerender(
      <GreetingPanel
        seat={3}
        nick="Вова"
        turn={intro({ mode: 'ready', speakerSeat: null, speakerNick: null })}
      />,
    );
    expect(screen.getByText('Все представились')).toBeTruthy();

    rerender(
      <GreetingPanel
        seat={3}
        nick="Вова"
        turn={intro({ mode: 'discussion', speakerSeat: null, speakerNick: null })}
      />,
    );
    expect(screen.getByText('Общее обсуждение')).toBeTruthy();
  });
});

describe('Этап 1.3: день по очереди и крупный экран выбывшего (Д-6, Д-11)', () => {
  it('день показывает, чей ход', () => {
    const turn: DayTurnPayload = {
      roundNo: 2,
      speakers: [1, 2, 3],
      speakerSeat: 2,
      speakerNick: 'Боря',
      index: 1,
      total: 3,
      isLast: false,
    };
    render(
      <DayPanel
        roundNo={2}
        role="civilian"
        morning={null}
        speakerSeat={null}
        dayTurn={turn}
        mySeat={1}
      />,
    );
    expect(screen.getByText(/Говорит игрок №2 — Боря · 2 из 3/)).toBeTruthy();
  });

  it('экран выбывшего пишет крупный заголовок', () => {
    render(
      <EliminatedPanel
        eliminated={{ seat: 3, cause: 'night', roundNo: 1 }}
      />,
    );
    const title = screen.getByRole('heading', { name: 'Вы выбыли и наблюдайте за игрой' });
    expect(title.className).toContain('eliminated-title');
  });
});
