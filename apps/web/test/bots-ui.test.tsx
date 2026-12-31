import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  HostActionsStatePayload,
  LastWordPayload,
  MafiaHintPayload,
  PhaseChangedPayload,
  PlayerView,
  SpeechPayload,
} from '../src/api/protocol';
import { HostGamePanel } from '../src/components/HostGamePanel';
import { SeatList } from '../src/components/SeatList';
import {
  LastWordPanel,
  MafiaHintBanner,
  SpeechFeed,
} from '../src/components/SpeechFeed';
import {
  clearHostToken,
  loadHostRooms,
  loadHostToken,
  rememberHostRoomCode,
  removeHostRoom,
  saveHostRoom,
  saveHostToken,
} from '../src/lib/storage';

const players: PlayerView[] = [
  { id: 'a', nick: 'Аня', seat: 1, connected: true },
  { id: 'b', nick: 'Бот 1', seat: 2, connected: true, isBot: true },
];

function speech(overrides: Partial<SpeechPayload> = {}): SpeechPayload {
  return {
    seat: 2,
    nick: 'Бот 1',
    kind: 'sheriff_found_mafia',
    targetSeat: 3,
    text: 'Я шериф. Ночью я проверил игрока 3 — он мафия.',
    phraseIds: ['P26', 'n03', 'P27'],
    at: 1000,
    ...overrides,
  };
}

describe('боты в интерфейсе', () => {
  it('в списке мест бот помечен значком и статусом «бот»', () => {
    render(<SeatList players={players} />);
    expect(screen.getByText(/🤖/)).toBeTruthy();
    expect(screen.getByText('бот')).toBeTruthy();
    expect(screen.getByText('2. Бот 1')).toBeTruthy();
  });

  it('ведущий видит профиль бота и может сменить его из списка мест (v0.16, Б-45)', () => {
    const bots: PlayerView[] = [
      { id: 'a', nick: 'Аня', seat: 1, connected: true },
      {
        id: 'b',
        nick: 'Бот 1',
        seat: 2,
        connected: true,
        isBot: true,
        botProfile: 'novice',
      },
    ];
    const onBotProfile = vi.fn();
    const { container } = render(
      <SeatList
        players={bots}
        hostControls={{ busy: false, onKick: vi.fn(), onMove: vi.fn(), onBotProfile }}
      />,
    );
    const select = screen.getByLabelText('Профиль бота 2. Бот 1') as HTMLSelectElement;
    expect(select.value).toBe('novice');
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      'Новичок',
      'Аналитик',
      'Агрессор',
    ]);
    // У человека селектора профиля нет.
    expect(screen.queryByLabelText('Профиль бота 1. Аня')).toBeNull();
    expect(container.querySelectorAll('.seat-bot-profile')).toHaveLength(1);

    fireEvent.change(select, { target: { value: 'aggressor' } });
    expect(onBotProfile).toHaveBeenCalledWith('b', 'aggressor');
  });

  it('без обработчика профиля (игровой экран) список мест не показывает селектор', () => {
    render(
      <SeatList
        players={[{ id: 'b', nick: 'Бот 1', seat: 1, connected: true, isBot: true }]}
        hostControls={{ busy: false, onKick: vi.fn(), onMove: vi.fn() }}
      />,
    );
    expect(screen.queryByLabelText(/Профиль бота/)).toBeNull();
  });

  it('лента реплик показывает номер, ник и текст', () => {
    render(<SpeechFeed speeches={[speech()]} />);
    expect(screen.getByText('Лента реплик')).toBeTruthy();
    expect(screen.getByText('№2')).toBeTruthy();
    expect(screen.getByText('Бот 1')).toBeTruthy();
    expect(screen.getByText(/проверил игрока 3 — он мафия/)).toBeTruthy();
  });

  it('пустая лента не занимает экран', () => {
    const { container } = render(<SpeechFeed speeches={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('панель последнего слова: говорит изгнанный, у него текст «У вас последнее слово»', () => {
    const lastWord: LastWordPayload = {
      seat: 4,
      nick: 'Вера',
      deadlineAt: Date.now() + 30_000,
      durationSec: 30,
    };
    render(<LastWordPanel lastWord={lastWord} mySeat={4} />);
    expect(screen.getByText('У вас последнее слово')).toBeTruthy();
    expect(screen.getByText(/Говорит игрок №4 — Вера/)).toBeTruthy();
    expect(screen.getByText(/Осталось: \d+ с/)).toBeTruthy();
  });

  it('панель последнего слова: остальные видят, что говорят не они', () => {
    const lastWord: LastWordPayload = {
      seat: 4,
      nick: 'Вера',
      deadlineAt: Date.now() + 30_000,
      durationSec: 30,
    };
    render(<LastWordPanel lastWord={lastWord} mySeat={1} />);
    expect(screen.getByRole('heading', { name: 'Последнее слово' })).toBeTruthy();
    expect(screen.getByText(/Выслушайте изгнанного/)).toBeTruthy();
  });

  it('подсказка дона показывается только при наличии и скрыта без неё', () => {
    const hint: MafiaHintPayload = {
      targetSeat: 3,
      text: 'Дон считает: игрок 3 — шериф. Его нужно убить.',
    };
    const { rerender } = render(<MafiaHintBanner hint={hint} />);
    expect(screen.getByText(/игрок 3 — шериф/)).toBeTruthy();
    rerender(<MafiaHintBanner hint={null} />);
    expect(screen.queryByText(/Дон считает/)).toBeNull();
  });
});

describe('«Мои комнаты» в хранилище браузера', () => {
  it('старый одиночный токен мигрирует в список комнат', () => {
    saveHostToken('legacy-token');
    const rooms = loadHostRooms();
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ code: '', hostToken: 'legacy-token' });
  });

  it('новая комната становится первой, код нормализуется в верхний регистр', () => {
    saveHostRoom('abc123', 'token-1');
    saveHostRoom('def456', 'token-2');
    const rooms = loadHostRooms();
    expect(rooms.map((room) => [room.code, room.hostToken])).toEqual([
      ['DEF456', 'token-2'],
      ['ABC123', 'token-1'],
    ]);
    expect(loadHostToken()).toBe('token-2');
  });

  it('одна комната не дублируется по коду или токену', () => {
    saveHostRoom('abc123', 'token-1');
    saveHostRoom('ABC123', 'token-1');
    saveHostRoom('abc123', 'token-1');
    expect(loadHostRooms()).toHaveLength(1);
  });

  it('хранится не больше 10 комнат', () => {
    for (let index = 0; index < 12; index += 1) {
      saveHostRoom(`CODE${index}`, `token-${index}`);
    }
    expect(loadHostRooms()).toHaveLength(10);
  });

  it('уточнение кода не меняет порядок и активную комнату', () => {
    saveHostRoom('abc123', 'token-1');
    saveHostRoom('def456', 'token-2');
    rememberHostRoomCode('token-1', 'zzz999');
    const rooms = loadHostRooms();
    expect(rooms.map((room) => room.code)).toEqual(['DEF456', 'ZZZ999']);
    expect(loadHostToken()).toBe('token-2');
  });

  it('удаление активной комнаты очищает токен, неактивной — нет', () => {
    saveHostRoom('abc123', 'token-1');
    saveHostRoom('def456', 'token-2');
    removeHostRoom('token-1');
    expect(loadHostToken()).toBe('token-2');
    removeHostRoom('token-2');
    expect(loadHostToken()).toBeNull();
    expect(loadHostRooms()).toEqual([]);
    clearHostToken();
  });
});

function phase(overrides: Partial<PhaseChangedPayload> = {}): PhaseChangedPayload {
  return {
    phaseId: 'game:1:last_word:1',
    phase: 'last_word',
    roundNo: 2,
    deadlineAt: null,
    durationMs: 0,
    nextPhase: null,
    ...overrides,
  };
}

const actions: HostActionsStatePayload = {
  phaseId: 'game:1:last_word:1',
  phase: 'last_word',
  roundNo: 2,
  deadlineAt: null,
  expected: [],
  doneCount: 0,
  waitingCount: 0,
};

function renderLastWord() {
  const onNext = vi.fn();
  const onAbort = vi.fn();
  const onNewRoom = vi.fn();
  render(
    <HostGamePanel
      code="ABC234"
      phase={phase({ deadlineAt: Date.now() + 30_000 })}
      votingMode="app"
      cardViews={null}
      actions={actions}
      nightResult={null}
      morning={null}
      voteState={null}
      voteResult={null}
      voteSpeech={null}
      lastWord={{ seat: 2, nick: 'Бот 1', deadlineAt: Date.now() + 30_000, durationSec: 30 }}
      speeches={[speech()]}
      dayTimer={null}
      dayTimerSec={0}
      seatNicks={{ 1: 'Аня', 2: 'Бот 1' }}
      timerBusy={false}
      abortBusy={false}
      newRoomBusy={false}
      onAbort={onAbort}
      onNewRoom={onNewRoom}
      advancing={false}
      cardBusy={false}
      voteBusy={false}
      error={null}
      onDismissError={() => {}}
      onNext={onNext}
      onHostVote={() => {}}
      onCloseVote={() => {}}
      onDayTimerStart={() => {}}
      onDayTimerStop={() => {}}
      onGrant={() => {}}
      onDeny={() => {}}
    />,
  );
  return { onNext, onAbort, onNewRoom };
}

describe('пульт ведущего: последнее слово, лента и завершение партии', () => {
  it('показывает фазу последнего слова и завершает её кнопкой', () => {
    const { onNext } = renderLastWord();
    expect(screen.getAllByText('Последнее слово').length).toBeGreaterThan(0);
    expect(screen.getByText(/Говорит игрок №2 — Бот 1/)).toBeTruthy();
    expect(screen.getByText(/проверил игрока 3 — он мафия/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Завершить последнее слово' }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('«Завершить игру» требует подтверждения', () => {
    const { onAbort } = renderLastWord();
    fireEvent.click(screen.getByRole('button', { name: 'Завершить игру' }));
    expect(onAbort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onAbort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Завершить игру' }));
    fireEvent.click(screen.getByRole('button', { name: 'Да, завершить игру' }));
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it('«Создать новую комнату» вызывает onNewRoom', () => {
    const { onNewRoom } = renderLastWord();
    fireEvent.click(screen.getByRole('button', { name: 'Создать новую комнату' }));
    expect(onNewRoom).toHaveBeenCalledTimes(1);
  });
});
