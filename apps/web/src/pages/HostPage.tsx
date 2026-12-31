import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BotProfile,
  CardViewsPayload,
  Composition,
  DayTimerPayload,
  DayTurnPayload,
  DefensePayload,
  ErrorPayload,
  GreetingTurnPayload,
  GameFinishedPayload,
  HostActionsStatePayload,
  HostRoomSummary,
  HostVoteBallot,
  LastWordPayload,
  MorningResultPayload,
  NightResultPayload,
  NominationsPayload,
  PhaseChangedPayload,
  RoomStatePayload,
  Settings,
  SpeechPayload,
  VoteResultPayload,
  VoteSpeechPayload,
  VoteStatePayload,
} from '../api/protocol';
import { HostFinalPanel } from '../components/FinalPanels';
import { HistoryPanel } from '../components/HistoryPanel';
import { HostGamePanel } from '../components/HostGamePanel';
import { HostLobby } from '../components/HostLobby';
import { SoundPanel } from '../components/SoundPanel';
import { TopBar } from '../components/TopBar';
import { NoticeBanner } from '../components/Banners';
import { phaseLabel } from '../lib/phases';
import { normalizeSettingsPatch } from '../lib/settings';
import {
  loadHostRooms,
  loadHostToken,
  rememberHostRoomCode,
  removeHostRoom,
  saveHostRoom,
} from '../lib/storage';
import { LobbySocket, type ConnectionStatus } from '../lib/socket';
import { audioEngine } from '../lib/audio';
import {
  finalPhrases,
  victoryMusic,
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
  const [switching, setSwitching] = useState(false);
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
  const [voteSpeech, setVoteSpeech] = useState<VoteSpeechPayload | null>(null);
  const [nominations, setNominations] = useState<NominationsPayload | null>(null);
  const [defense, setDefense] = useState<DefensePayload | null>(null);
  const [lastWord, setLastWord] = useState<LastWordPayload | null>(null);
  const [speeches, setSpeeches] = useState<SpeechPayload[]>([]);
  const [myRooms, setMyRooms] = useState<HostRoomSummary[]>([]);
  const [abortBusy, setAbortBusy] = useState(false);
  const [newRoomBusy, setNewRoomBusy] = useState(false);
  const [dayTimer, setDayTimer] = useState<DayTimerPayload | null>(null);
  const [greetingTurn, setGreetingTurn] = useState<GreetingTurnPayload | null>(null);
  const [dayTurn, setDayTurn] = useState<DayTurnPayload | null>(null);
  const [finished, setFinished] = useState<GameFinishedPayload | null>(null);
  const [newGameBusy, setNewGameBusy] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const [voteBusy, setVoteBusy] = useState(false);
  const [timerBusy, setTimerBusy] = useState(false);
  /** Ссылка/QR от сервера: абсолютный LAN-адрес или относительный путь `/r/CODE`. */
  const [joinUrlRaw, setJoinUrlRaw] = useState('');

  // Актуальная комната для обработчиков сокета без пересоздания подписок.
  const roomRef = useRef<RoomStatePayload | null>(null);
  const audioPhaseRef = useRef<PhaseChangedPayload['phase'] | null>(null);
  const expiredTimerRef = useRef<string | null>(null);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  const applyState = useCallback((payload: RoomStatePayload) => {
    setRoom(payload);
    setPhase(payload.game ? 'started' : 'lobby');
  }, []);

  /** Сброс экранов партии при переходе в другую комнату или новую партию. */
  const resetRoomView = useCallback(() => {
    setFinished(null);
    setPhaseInfo(null);
    setActions(null);
    setNightResult(null);
    setMorning(null);
    setVoteState(null);
    setVoteResult(null);
    setVoteSpeech(null);
    setNominations(null);
    setDefense(null);
    setLastWord(null);
    setSpeeches([]);
    setDayTimer(null);
    setGreetingTurn(null);
    setDayTurn(null);
    setCardViews(null);
    audioEngine.stopVoice();
    audioEngine.stopMusic();
  }, []);

  /** Статусы комнат из списка «Мои комнаты» (§4.11.5). */
  const refreshRooms = useCallback(
    async (tokens?: string[]): Promise<void> => {
      const stored = loadHostRooms();
      const list = tokens ?? stored.map((item) => item.hostToken);
      if (list.length === 0) {
        setMyRooms([]);
        return;
      }
      const connected = await socket.ensureConnected();
      if (!connected) {
        return;
      }
      const result = await socket.hostRooms(list);
      if (!result.ok) {
        return;
      }
      for (const room of result.data.rooms) {
        if (room.code) {
          rememberHostRoomCode(room.token, room.code);
        }
      }
      setMyRooms(result.data.rooms.filter((room) => room.code !== ''));
    },
    [socket],
  );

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
        setLastWord(null);
        setSpeeches([]);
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
      setVoteSpeech(null);
      setNominations(null);
      setDefense(null);
      setLastWord(null);
      setSpeeches([]);
      setDayTimer(null);
      setGreetingTurn(null);
      setDayTurn(null);
      setCardViews(null);
      audioEngine.stopVoice();
      audioEngine.stopMusic();
    });
    const offPhase = socket.on('phase:changed', (payload) => {
      if (!cancelled) {
        setPhaseInfo(payload);
        if (
          payload.phase === 'dealing' ||
          payload.phase === 'greeting' ||
          payload.phase === 'night_intro'
        ) {
          setNightResult(null);
          setMorning(null);
          setActions(null);
        }
        if (payload.phase !== 'vote') {
          setVoteState(null);
          setVoteResult(null);
        }
        if (payload.phase !== 'vote_speech') {
          setVoteSpeech(null);
        }
        if (payload.phase !== 'day') {
          setNominations(null);
        }
        if (payload.phase !== 'defense') {
          setDefense(null);
        }
        if (payload.phase !== 'last_word') {
          setLastWord(null);
        }
        if (payload.phase !== 'day') {
          setDayTimer(null);
          setDayTurn(null);
        }
        if (payload.phase !== 'greeting') {
          setGreetingTurn(null);
        }
        // Озвучка подфазы и музыка (§4.6.2, §4.6.4).
        const scenario = phaseAudio(payload.phase, {
          roundNo: payload.roundNo,
          mafiaCount: roomRef.current?.compositionPreview.mafia ?? 1,
          previousPhase: audioPhaseRef.current,
        });
        audioPhaseRef.current = payload.phase;
        audioEngine.stopVoice();
        if (scenario.music === null) audioEngine.stopMusic();
        else if (scenario.music !== undefined) audioEngine.playMusic(scenario.music);
        if (scenario.phrases.length > 0) {
          audioEngine.playSequence(scenario.phrases, { gapMs: scenario.gapMs ?? 160, duck: true });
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
    const offVoteSpeech = socket.on('vote:speech', (payload) => {
      if (!cancelled) {
        setVoteSpeech(payload);
        setPhaseInfo((current) =>
          current && current.phase === 'vote_speech'
            ? { ...current, deadlineAt: payload.deadlineAt }
            : current,
        );
      }
    });
    const offNominations = socket.on('day:nominations', (payload) => {
      if (!cancelled) {
        setNominations(payload);
      }
    });
    const offDefense = socket.on('day:defense', (payload) => {
      if (!cancelled) {
        setDefense(payload);
        setPhaseInfo((current) =>
          current && current.phase === 'defense'
            ? { ...current, deadlineAt: payload.deadlineAt }
            : current,
        );
      }
    });
    const offLastWord = socket.on('last_word', (payload) => {
      if (cancelled) {
        return;
      }
      setLastWord(payload);
      setPhaseInfo((current) =>
        current && current.phase === 'last_word'
          ? { ...current, deadlineAt: payload.deadlineAt }
          : current,
      );
    });
    const offSpeech = socket.on('speech', (payload) => {
      if (cancelled) {
        return;
      }
      setSpeeches((current) => [...current, payload].slice(-20));
      if (payload.phraseIds.length > 0) {
        audioEngine.playSequence(payload.phraseIds, { gapMs: 120, duck: true });
      }
    });
    const offGreetingTurn = socket.on('greeting:turn', (payload) => {
      if (cancelled) {
        return;
      }
      setGreetingTurn(payload);
      // Д-1: в локальной игре голосом объявляет устройство ведущего; в remote — телефоны.
      // Для первого игрока ждём, пока доиграет P23 «Знакомство».
      if (
        payload.mode === 'intro' &&
        payload.speakerSeat !== null &&
        roomRef.current?.settings.playMode !== 'remote'
      ) {
        const number = `n${String(payload.speakerSeat).padStart(2, '0')}`;
        const delay = payload.index === 0 ? 8_200 : 0;
        window.setTimeout(() => {
          if (!cancelled) {
            audioEngine.playSequence(['P14a', number], { gapMs: 120, duck: true });
          }
        }, delay);
      }
    });
    const offDayTurn = socket.on('day:turn', (payload) => {
      if (cancelled) {
        return;
      }
      setDayTurn(payload);
    });
    const offFinished = socket.on('game:finished', (payload) => {
      if (!cancelled) {
        setFinished(payload);
        setDayTimer(null);
        setLastWord(null);
        audioEngine.playMusic(victoryMusic(payload.winner));
        audioEngine.playSequence(finalPhrases(payload.winner), { gapMs: 120, duck: true });
      }
    });
    const offAborted = socket.on('game:aborted', () => {
      // P20 играет обработчик game:finished с winner='aborted'.
    });
    const offViews = socket.on('host:card_views', (payload) => {
      if (!cancelled) {
        setCardViews(payload);
      }
    });

    const boot = async (): Promise<void> => {
      socket.connect();
      const token = socket.getToken();
      const connected = await socket.ensureConnected();
      if (cancelled) {
        return;
      }
      if (!connected) {
        setError(OFFLINE);
        setPhase('no-room');
        return;
      }
      void refreshRooms();
      if (!token) {
        setPhase('no-room');
        return;
      }
      const result = await socket.hostResume();
      if (cancelled) {
        return;
      }
      if (result.ok) {
        saveHostRoom(result.data.state.code, token);
        setJoinUrlRaw(result.data.joinUrl);
        applyState(result.data.state);
        void refreshRooms();
        return;
      }
      removeHostRoom(token);
      socket.setToken(null);
      setPhase('no-room');
      setNotice(
        'Сохранённая сессия ведущего не найдена — выберите комнату из списка или создайте новую.',
      );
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
      offVoteSpeech();
      offNominations();
      offDefense();
      offLastWord();
      offSpeech();
      offGreetingTurn();
      offDayTurn();
      offFinished();
      offAborted();
      offViews();
      socket.dispose();
    };
  }, [socket, applyState, refreshRooms]);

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
      saveHostRoom(result.data.code, result.data.hostToken);
      socket.setToken(result.data.hostToken);
      setJoinUrlRaw(result.data.joinUrl);
      resetRoomView();
      const stateResult = await socket.requestState();
      if (stateResult.ok) {
        applyState(stateResult.data);
      } else {
        setError(stateResult.error);
      }
      void refreshRooms();
    } finally {
      setCreating(false);
    }
  };

  /** Переключение на одну из сохранённых комнат («Мои комнаты»). */
  const switchRoom = async (token: string): Promise<void> => {
    if (switching) {
      return;
    }
    setSwitching(true);
    setError(null);
    setNotice(null);
    resetRoomView();
    socket.disconnect();
    socket.setToken(token);
    socket.connect();
    const connected = await socket.ensureConnected();
    if (!connected) {
      setSwitching(false);
      setError(OFFLINE);
      return;
    }
    const result = await socket.hostResume();
    if (result.ok) {
      saveHostRoom(result.data.state.code, token);
      setJoinUrlRaw(result.data.joinUrl);
      applyState(result.data.state);
    } else {
      removeHostRoom(token);
      setError(result.error);
    }
    setSwitching(false);
    void refreshRooms();
  };

  const forgetRoom = (token: string): void => {
    removeHostRoom(token);
    setMyRooms((current) => current.filter((item) => item.token !== token));
    if (socket.getToken() === token) {
      socket.setToken(null);
      setRoom(null);
      setPhase('no-room');
      setJoinUrlRaw('');
      resetRoomView();
    }
  };

  const addBot = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await socket.hostAddBot();
    setBusy(false);
    if (result.ok) {
      applyState(result.data);
    } else {
      setError(result.error);
    }
  };

  /** Смена профиля бота в лобби (v0.16, Б-45). */
  const setBotProfile = async (playerId: string, profile: BotProfile): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await socket.hostSetBotProfile(playerId, profile);
    setBusy(false);
    if (result.ok) {
      applyState(result.data);
    } else {
      setError(result.error);
    }
  };

  const abortGame = async (): Promise<void> => {
    if (abortBusy) {
      return;
    }
    setAbortBusy(true);
    setError(null);
    const result = await socket.hostAbort();
    setAbortBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    applyState(result.data);
    void refreshRooms();
  };

  const createAndSwitch = async (): Promise<void> => {
    if (newRoomBusy) {
      return;
    }
    setNewRoomBusy(true);
    try {
      await createRoom();
    } finally {
      setNewRoomBusy(false);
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

  /** Этап 1.3 (Д-2): «Передать ход другому игроку» / «Общее обсуждение». */
  const nextGreetingTurn = async (): Promise<void> => {
    if (advancing) {
      return;
    }
    setAdvancing(true);
    setError(null);
    const result = await socket.hostGreetingNext();
    setAdvancing(false);
    if (result.ok) {
      setPhaseInfo(result.data);
    } else {
      setError(result.error);
    }
  };

  /** Этап 1.3 (Д-6, Д-7): «Следующий» в дне; после последнего — оправдания. */
  const nextDayTurn = async (): Promise<void> => {
    if (advancing) {
      return;
    }
    setAdvancing(true);
    setError(null);
    const result = await socket.hostDayNext();
    setAdvancing(false);
    if (result.ok) {
      setPhaseInfo(result.data);
    } else {
      setError(result.error);
    }
  };

  const overrideAction = async (
    phaseId: string,
    playerId: string,
    targetSeat: number | null,
  ): Promise<void> => {
    if (actionBusy) {
      return;
    }
    setActionBusy(true);
    setError(null);
    const result = await socket.hostOverrideAction(phaseId, playerId, targetSeat);
    setActionBusy(false);
    if (result.ok) {
      setActions(result.data);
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

  // Сервер отдаёт абсолютный адрес с LAN-IP (или BASE_URL), чтобы телефоны в
  // той же сети открывали комнату, а не localhost. Относительный путь
  // достраиваем текущим origin (в тестах/без сети).
  const joinUrl = joinUrlRaw
    ? /^https?:\/\//i.test(joinUrlRaw)
      ? joinUrlRaw
      : `${typeof window !== 'undefined' ? window.location.origin : ''}${joinUrlRaw}`
    : room && typeof window !== 'undefined'
      ? `${window.location.origin}/r/${room.code}`
      : '';

  const seatNicks: Record<number, string> = {};
  for (const player of room?.players ?? []) {
    seatNicks[player.seat] = player.nick;
  }

  const roomStatusLabel = (entry: HostRoomSummary): string => {
    if (entry.running) {
      const phaseText = entry.phase ? phaseLabel(entry.phase) : 'идёт партия';
      return `${phaseText}${entry.roundNo ? ` · круг ${entry.roundNo}` : ''}`;
    }
    if (entry.finished) {
      return 'партия завершена';
    }
    return `лобби · игроков ${entry.players}`;
  };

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

            {myRooms.length > 0 && (
              <section className="panel rooms-panel" aria-labelledby="my-rooms-title">
                <div className="panel-head">
                  <h2 id="my-rooms-title">Мои комнаты</h2>
                  <span className="muted">сохранены в этом браузере</span>
                </div>
                <ul className="rooms-list">
                  {myRooms.map((entry) => (
                    <li key={entry.token} className="rooms-row">
                      <span className="room-code-small">{entry.code}</span>
                      <span className="rooms-status">{roomStatusLabel(entry)}</span>
                      <span className="rooms-actions">
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={switching}
                          onClick={() => void switchRoom(entry.token)}
                        >
                          {switching ? 'Подключаем…' : 'Открыть'}
                        </button>
                        <button
                          type="button"
                          className="button button-quiet button-small"
                          disabled={switching}
                          onClick={() => forgetRoom(entry.token)}
                        >
                          Убрать из списка
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="hint">
                  «Создать комнату» всегда открывает новую комнату; прежние остаются здесь.
                </p>
              </section>
            )}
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
            onAddBot={() => void addBot()}
            onBotProfile={(playerId, profile) => void setBotProfile(playerId, profile)}
            onNewRoom={() => void createAndSwitch()}
            creatingRoom={newRoomBusy || creating}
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
            voteSpeech={voteSpeech}
            nominations={nominations}
            defense={defense}
            lastWord={lastWord}
            speeches={speeches}
            dayTimer={dayTimer}
            dayTimerSec={room.settings.dayTimerSec}
            greetingTurn={greetingTurn}
            dayTurn={dayTurn}
            turnMode={room.settings.turnMode !== false}
            seatNicks={seatNicks}
            timerBusy={timerBusy}
            abortBusy={abortBusy}
            newRoomBusy={newRoomBusy || creating}
            onAbort={() => void abortGame()}
            onNewRoom={() => void createAndSwitch()}
            advancing={advancing}
            actionBusy={actionBusy}
            onOverrideAction={(phaseId, playerId, targetSeat) =>
              void overrideAction(phaseId, playerId, targetSeat)
            }
            cardBusy={cardBusy}
            voteBusy={voteBusy}
            error={error}
            onDismissError={() => setError(null)}
            onNext={() => void startNight()}
            onGreetingNext={() => void nextGreetingTurn()}
            onDayNext={() => void nextDayTurn()}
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
