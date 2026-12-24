import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CardViewsPayload,
  Composition,
  DayTimerPayload,
  ErrorPayload,
  GameFinishedPayload,
  HostActionsStatePayload,
  HostVoteBallot,
  MorningResultPayload,
  NightResultPayload,
  PhaseChangedPayload,
  RoomStatePayload,
  Settings,
  VoteResultPayload,
  VoteStatePayload,
} from '../api/protocol';
import { HostFinalPanel } from '../components/FinalPanels';
import { HistoryPanel } from '../components/HistoryPanel';
import { HostGamePanel } from '../components/HostGamePanel';
import { HostLobby } from '../components/HostLobby';
import { SoundPanel } from '../components/SoundPanel';
import { TopBar } from '../components/TopBar';
import { NoticeBanner } from '../components/Banners';
import { normalizeSettingsPatch } from '../lib/settings';
import { clearHostToken, loadHostToken, saveHostToken } from '../lib/storage';
import { LobbySocket, type ConnectionStatus } from '../lib/socket';
import { audioEngine } from '../lib/audio';
import {
  finalPhrases,
  morningPhrases,
  phaseAudio,
  voteResultPhrases,
} from '../lib/audio-scenario';

const OFFLINE: ErrorPayload = {
  code: 'E_SERVER',
  message: 'Нет соединения с сервером. Проверьте сеть — соединение восстановится само.',
};

type HostPhase = 'boot' | 'no-room' | 'lobby' | 'started';

/** Лобби ведущего: H-1 без токена, H-2/H-10 с комнатой. */
export function HostPage() {
  const [socket] = useState(
    () => new LobbySocket({ token: loadHostToken(), autoConnect: false }),
  );
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [phase, setPhase] = useState<HostPhase>('boot');
  const [room, setRoom] = useState<RoomStatePayload | null>(null);
  const [error, setError] = useState<ErrorPayload | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingComposition, setSavingComposition] = useState(false);
  const [starting, setStarting] = useState(false);
  const [phaseInfo, setPhaseInfo] = useState<PhaseChangedPayload | null>(null);
  const [cardViews, setCardViews] = useState<CardViewsPayload | null>(null);
  const [actions, setActions] = useState<HostActionsStatePayload | null>(null);
  const [nightResult, setNightResult] = useState<NightResultPayload | null>(null);
  const [morning, setMorning] = useState<MorningResultPayload | null>(null);
  const [voteState, setVoteState] = useState<VoteStatePayload | null>(null);
  const [voteResult, setVoteResult] = useState<VoteResultPayload | null>(null);
  const [dayTimer, setDayTimer] = useState<DayTimerPayload | null>(null);
  const [finished, setFinished] = useState<GameFinishedPayload | null>(null);
  const [newGameBusy, setNewGameBusy] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const [voteBusy, setVoteBusy] = useState(false);
  const [timerBusy, setTimerBusy] = useState(false);

  // Актуальная комната для обработчиков сокета без пересоздания подписок.
  const roomRef = useRef<RoomStatePayload | null>(null);
  const expiredTimerRef = useRef<string | null>(null);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  const applyState = useCallback((payload: RoomStatePayload) => {
    setRoom(payload);
    setPhase(payload.game ? 'started' : 'lobby');
  }, []);

  useEffect(() => {
    let cancelled = false;
    const offStatus = socket.onStatus(setStatus);
    const offError = socket.onError((payload) => {
      if (cancelled) {
        return;
      }
      // Недействительный сохранённый токен разбирает загрузка сессии.
      if (payload.code === 'E_FORBIDDEN' && payload.message.toLowerCase().includes('токен')) {
        return;
      }
      setError(payload);
    });
    const offState = socket.on('room:state', (payload) => {
      if (!cancelled) {
        applyState(payload);
      }
    });
    const offStarted = socket.on('game:started', () => {
      if (!cancelled) {
        setFinished(null);
        setPhase('started');
      }
    });
    const offNewGame = socket.on('game:new', () => {
      if (cancelled) {
        return;
      }
      // H-8 → H-2: финал закрыт, игроки остаются на своих местах.
      setFinished(null);
      setPhaseInfo(null);
      setActions(null);
      setNightResult(null);
      setMorning(null);
      setVoteState(null);
      setVoteResult(null);
      setDayTimer(null);
      setCardViews(null);
      audioEngine.stopVoice();
      audioEngine.stopMusic();
    });
    const offPhase = socket.on('phase:changed', (payload) => {
      if (!cancelled) {
        setPhaseInfo(payload);
        if (payload.phase === 'dealing' || payload.phase === 'night_intro') {
          setNightResult(null);
          setMorning(null);
          setActions(null);
        }
        if (payload.phase !== 'vote') {
          setVoteState(null);
          setVoteResult(null);
        }
        if (payload.phase !== 'day') {
          setDayTimer(null);
        }
        // Озвучка подфазы и музыка (§4.6.2, §4.6.4).
        const scenario = phaseAudio(payload.phase, {
          roundNo: payload.roundNo,
          mafiaCount: roomRef.current?.compositionPreview.mafia ?? 1,
        });
        audioEngine.stopVoice();
        if (scenario.phrases.length > 0) {
          audioEngine.playSequence(scenario.phrases, { gapMs: 160 });
        }
        if (scenario.music === null) {
          audioEngine.stopMusic();
        } else if (scenario.music !== undefined) {
          audioEngine.playMusic(scenario.music);
        }
      }
    });
    const offDayTimer = socket.on('day:timer', (payload) => {
      if (cancelled) {
        return;
      }
      setDayTimer(payload.speakerSeat === null && payload.durationSec === 0 ? null : payload);
      if (payload.expired) {
        const key = `${payload.speakerSeat}:${payload.endsAt}`;
        if (expiredTimerRef.current !== key) {
          expiredTimerRef.current = key;
          audioEngine.playPhrase('P22');
        }
      }
    });
    const offActions = socket.on('host:actions_state', (payload) => {
      if (!cancelled) {
        setActions(payload);
      }
    });
    const offNightResult = socket.on('host:night_result', (payload) => {
      if (!cancelled) {
        setNightResult(payload);
      }
    });
    const offMorning = socket.on('morning:result', (payload) => {
      if (!cancelled) {
        setMorning(payload);
        // P08 только что объявил утро; итог — после короткой паузы.
        window.setTimeout(() => {
          audioEngine.playSequence(morningPhrases(payload.killedSeat), { gapMs: 120, duck: true });
        }, 2600);
      }
    });
    const offVoteState = socket.on('vote:state', (payload) => {
      if (!cancelled) {
        setVoteState(payload);
      }
    });
    const offVoteResult = socket.on('vote:result', (payload) => {
      if (!cancelled) {
        setVoteResult(payload);
        audioEngine.playSequence(voteResultPhrases(payload), { gapMs: 120, duck: true });
      }
    });
    const offFinished = socket.on('game:finished', (payload) => {
      if (!cancelled) {
        setFinished(payload);
        setDayTimer(null);
        audioEngine.playSequence(finalPhrases(payload.winner), { gapMs: 120 });
        audioEngine.playMusic('M3');
      }
    });
    const offAborted = socket.on('game:aborted', () => {
      if (!cancelled) {
        audioEngine.playPhrase('P20');
      }
    });
    const offViews = socket.on('host:card_views', (payload) => {
      if (!cancelled) {
        setCardViews(payload);
      }
    });

    const boot = async (): Promise<void> => {
      socket.connect();
      const token = socket.getToken();
      if (!token) {
        setPhase('no-room');
        return;
      }
      const connected = await socket.ensureConnected();
      if (cancelled) {
        return;
      }
      if (!connected) {
        setError(OFFLINE);
        setPhase('no-room');
        return;
      }
      const result = await socket.hostResume();
      if (cancelled) {
        return;
      }
      if (result.ok) {
        applyState(result.data.state);
        return;
      }
      clearHostToken();
      socket.setToken(null);
      setPhase('no-room');
      setNotice('Сохранённая сессия ведущего не найдена — создайте новую комнату.');
    };

    void boot();

    return () => {
      cancelled = true;
      offStatus();
      offError();
      offState();
      offStarted();
      offNewGame();
      offPhase();
      offDayTimer();
      offActions();
      offNightResult();
      offMorning();
      offVoteState();
      offVoteResult();
      offFinished();
      offAborted();
      offViews();
      socket.dispose();
    };
  }, [socket, applyState]);

  const createRoom = async (): Promise<void> => {
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const connected = await socket.ensureConnected();
      if (!connected) {
        setError(OFFLINE);
        return;
      }
      const result = await socket.hostCreate();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      saveHostToken(result.data.hostToken);
      socket.setToken(result.data.hostToken);
      const stateResult = await socket.requestState();
      if (stateResult.ok) {
        applyState(stateResult.data);
      } else {
        setError(stateResult.error);
      }
    } finally {
      setCreating(false);
    }
  };

  const kick = async (playerId: string): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await socket.hostKick(playerId);
    setBusy(false);
    if (result.ok) {
      applyState(result.data);
    } else {
      setError(result.error);
    }
  };

  const move = async (playerId: string, direction: -1 | 1): Promise<void> => {
    if (busy || !room) {
      return;
    }
    const order = room.players.map((player) => player.id);
    const index = order.indexOf(playerId);
    const target = index + direction;
    const first = order[index];
    const second = order[target];
    if (index < 0 || first === undefined || second === undefined) {
      return;
    }
    order[index] = second;
    order[target] = first;
    setBusy(true);
    setError(null);
    const result = await socket.hostReorder(order);
    setBusy(false);
    if (result.ok) {
      applyState(result.data);
    } else {
      setError(result.error);
    }
  };

  const changeSettings = async (patch: Partial<Settings>): Promise<void> => {
    if (!room || savingSettings) {
      return;
    }
    const previous = room.settings;
    const { patch: effectivePatch, settings } = normalizeSettingsPatch(previous, patch);
    setRoom({ ...room, settings });
    setSavingSettings(true);
    setError(null);
    const result = await socket.hostSetSettings(effectivePatch);
    setSavingSettings(false);
    if (result.ok) {
      applyState(result.data);
    } else {
      setRoom((current) => (current ? { ...current, settings: previous } : current));
      setError(result.error);
    }
  };

  const saveComposition = async (composition: Composition): Promise<void> => {
    if (savingComposition) {
      return;
    }
    setSavingComposition(true);
    setError(null);
    const result = await socket.hostSetComposition(composition);
    setSavingComposition(false);
    if (result.ok) {
      applyState(result.data.state);
    } else {
      setError(result.error);
    }
  };

  const startGame = async (): Promise<void> => {
    if (starting || !room) {
      return;
    }
    setStarting(true);
    setError(null);
    const result = await socket.hostStart();
    setStarting(false);
    if (result.ok) {
      setPhase('started');
      setRoom((current) =>
        current
          ? {
              ...current,
              game: {
                gameId: result.data.gameId,
                phase: result.data.phase,
                roundNo: result.data.roundNo,
                deadlineAt: result.data.deadlineAt,
              },
            }
          : current,
      );
    } else {
      setError(result.error);
    }
  };

  const startNewGame = async (): Promise<void> => {
    if (newGameBusy) {
      return;
    }
    setNewGameBusy(true);
    setError(null);
    const result = await socket.hostNewGame();
    setNewGameBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    applyState(result.data);
  };

  const startNight = async (): Promise<void> => {
    if (advancing) {
      return;
    }
    setAdvancing(true);
    setError(null);
    const result = await socket.hostNext();
    setAdvancing(false);
    if (result.ok) {
      setPhaseInfo(result.data);
    } else {
      setError(result.error);
    }
  };

  const submitHostVote = async (roundNo: number, ballots: HostVoteBallot[]): Promise<void> => {
    if (voteBusy) {
      return;
    }
    setVoteBusy(true);
    setError(null);
    const result = await socket.hostVoteResult(roundNo, ballots);
    setVoteBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setVoteResult(result.data);
  };

  const closeVoteNow = async (roundNo: number): Promise<void> => {
    if (voteBusy) {
      return;
    }
    setVoteBusy(true);
    setError(null);
    const result = await socket.closeVote(roundNo);
    setVoteBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setVoteResult(result.data);
  };

  const startDayTimer = async (): Promise<void> => {
    if (timerBusy) {
      return;
    }
    setTimerBusy(true);
    setError(null);
    const result = await socket.dayTimerStart(null);
    setTimerBusy(false);
    if (result.ok) {
      setDayTimer(result.data);
    } else {
      setError(result.error);
    }
  };

  const stopDayTimer = async (): Promise<void> => {
    if (timerBusy) {
      return;
    }
    setTimerBusy(true);
    setError(null);
    const result = await socket.dayTimerStop();
    setTimerBusy(false);
    if (result.ok) {
      setDayTimer(null);
    } else {
      setError(result.error);
    }
  };

  const grantRepeat = async (playerId: string): Promise<void> => {
    if (cardBusy) {
      return;
    }
    setCardBusy(true);
    setError(null);
    const result = await socket.hostCardGrant(playerId);
    setCardBusy(false);
    if (result.ok) {
      setCardViews(result.data);
    } else {
      setError(result.error);
    }
  };

  const denyRepeat = async (playerId: string): Promise<void> => {
    if (cardBusy) {
      return;
    }
    setCardBusy(true);
    setError(null);
    const result = await socket.hostCardDeny(playerId);
    setCardBusy(false);
    if (result.ok) {
      setCardViews(result.data);
    } else {
      setError(result.error);
    }
  };

  const phaseView: PhaseChangedPayload | null =
    phaseInfo ??
    (room?.game
      ? {
          phaseId: `${room.game.gameId}:${room.game.roundNo}:${room.game.phase}`,
          phase: room.game.phase,
          roundNo: room.game.roundNo,
          deadlineAt: room.game.deadlineAt,
          durationMs: 0,
          nextPhase: null,
        }
      : null);

  const joinUrl =
    room && typeof window !== 'undefined'
      ? `${window.location.origin}/r/${room.code}`
      : '';

  const seatNicks: Record<number, string> = {};
  for (const player of room?.players ?? []) {
    seatNicks[player.seat] = player.nick;
  }

  return (
    <div className="app">
      <TopBar status={status} />
      <main className="page">
        {finished && (
          <div className="stack">
            <HostFinalPanel
              finished={finished}
              onNewGame={() => void startNewGame()}
              newGameBusy={newGameBusy}
            />
            {room && <HistoryPanel code={room.code} refreshKey={finished.gameId} />}
          </div>
        )}

        {!finished && phase === 'boot' && (
          <div className="panel loading-panel" role="status">
            <span className="spinner" aria-hidden="true" />
            <p>Восстанавливаем комнату…</p>
          </div>
        )}

        {!finished && phase === 'no-room' && (
          <div className="stack">
            <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />
            <section className="panel hero-panel" aria-labelledby="host-start-title">
              <p className="eyebrow">Ведущий</p>
              <h1 id="host-start-title">Создайте комнату</h1>
              <p className="muted">
                В комнате будет код и QR-код для игроков. Настройте состав и режим,
                затем нажмите «Начать игру».
              </p>
              {error && (
                <div className="banner banner-error" role="alert">
                  {error.message}
                </div>
              )}
              <button
                type="button"
                className="button button-primary button-large"
                onClick={() => void createRoom()}
                disabled={creating}
              >
                {creating ? 'Создаём комнату…' : 'Создать комнату'}
              </button>
              {status !== 'connected' && (
                <p className="hint hint-warn">
                  {status === 'connecting' ? 'Подключаемся к серверу…' : 'Нет связи с сервером.'}
                </p>
              )}
              <p className="hint">Постоянной учётной записи нет: комната живёт 24 часа.</p>
            </section>
          </div>
        )}

        {!finished && (phase === 'lobby' || phase === 'started') && room && (
          <SoundPanel compact />
        )}

        {!finished && phase === 'lobby' && room && (
          <HostLobby
            state={room}
            joinUrl={joinUrl}
            connected={status === 'connected'}
            error={error}
            notice={notice}
            onDismissError={() => setError(null)}
            onDismissNotice={() => setNotice(null)}
            onKick={(playerId) => void kick(playerId)}
            onMove={(playerId, direction) => void move(playerId, direction)}
            onSettingsChange={(patch) => void changeSettings(patch)}
            onCompositionSave={(composition) => void saveComposition(composition)}
            onStart={() => void startGame()}
            savingSettings={savingSettings}
            savingComposition={savingComposition}
            starting={starting}
            busy={busy}
          />
        )}

        {!finished && phase === 'started' && room && (
          <HostGamePanel
            code={room.code}
            phase={phaseView}
            votingMode={room.settings.votingMode}
            cardViews={cardViews}
            actions={actions}
            nightResult={nightResult}
            morning={morning}
            voteState={voteState}
            voteResult={voteResult}
            dayTimer={dayTimer}
            dayTimerSec={room.settings.dayTimerSec}
            seatNicks={seatNicks}
            timerBusy={timerBusy}
            advancing={advancing}
            cardBusy={cardBusy}
            voteBusy={voteBusy}
            error={error}
            onDismissError={() => setError(null)}
            onNext={() => void startNight()}
            onHostVote={(roundNo, ballots) => void submitHostVote(roundNo, ballots)}
            onCloseVote={(roundNo) => void closeVoteNow(roundNo)}
            onDayTimerStart={() => void startDayTimer()}
            onDayTimerStop={() => void stopDayTimer()}
            onGrant={(playerId) => void grantRepeat(playerId)}
            onDeny={(playerId) => void denyRepeat(playerId)}
          />
        )}
      </main>
    </div>
  );
}
