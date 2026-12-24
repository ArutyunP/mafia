import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlayerView } from '../src/api/protocol';
import { SeatList } from '../src/components/SeatList';

const players: PlayerView[] = [
  { id: 'a', nick: 'Аня', seat: 1, connected: true },
  { id: 'b', nick: 'Боря', seat: 2, connected: false },
];

describe('список мест', () => {
  it('рисует места в формате «1. Ник» и статус связи', () => {
    render(<SeatList players={players} />);
    expect(screen.getByText('1. Аня')).toBeTruthy();
    expect(screen.getByText('2. Боря')).toBeTruthy();
    expect(screen.getByText('на связи')).toBeTruthy();
    expect(screen.getByText('отключён')).toBeTruthy();
  });

  it('у игрока нет кнопок управления', () => {
    render(<SeatList players={players} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('перестановка вызывает onMove с направлением', () => {
    const onMove = vi.fn();
    render(
      <SeatList
        players={players}
        hostControls={{ busy: false, onKick: vi.fn(), onMove }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Переставить 2. Боря выше' }));
    expect(onMove).toHaveBeenCalledWith('b', -1);
  });

  it('первое место нельзя поднять, последнее — опустить', () => {
    render(
      <SeatList players={players} hostControls={{ busy: false, onKick: vi.fn(), onMove: vi.fn() }} />,
    );

    const upFirst = screen.getByRole('button', { name: 'Переставить 1. Аня выше' }) as HTMLButtonElement;
    const downLast = screen.getByRole('button', { name: 'Переставить 2. Боря ниже' }) as HTMLButtonElement;
    expect(upFirst.disabled).toBe(true);
    expect(downLast.disabled).toBe(true);
  });

  it('удаление требует подтверждения', () => {
    const onKick = vi.fn();
    render(
      <SeatList players={players} hostControls={{ busy: false, onKick, onMove: vi.fn() }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Убрать игрока 2. Боря' }));
    expect(onKick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Точно убрать' }));
    expect(onKick).toHaveBeenCalledWith('b');
  });

  it('удаление можно отменить', () => {
    const onKick = vi.fn();
    render(
      <SeatList players={players} hostControls={{ busy: false, onKick, onMove: vi.fn() }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Убрать игрока 1. Аня' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onKick).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Точно убрать' })).toBeNull();
  });
});
