import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ActionOptionsPayload,
  CardViewMode,
  CheckResultPayload,
  DayTurnPayload,
  DefensePayload,
  ErrorPayload,
  GreetingTurnPayload,
  GameFinishedPayload,
  LastWordPayload,
  MafiaHintPayload,
  MafiaTeamPayload,
  MorningResultPayload,
  NominationsPayload,
  PhaseChangedPayload,
  PlayerCardState,
  PlayerEliminatedPayload,
  RoleAssignedPayload,
  RoomStatePayload,
  SpeechPayload,
  VoteCastPayload,
  VoteResultPayload,
  VoteSpeechPayload,
  VoteStatePayload,
} from '../api/protocol';
import { CardPanel } from '../components/CardPanel';
import { ChatPhrasePanel } from '../components/ChatPhrasePanel';
import { CheckAnswerBanner } from '../components/CheckAnswerBanner';
import {
  DayPanel,
  DefensePanel,
  EliminatedPanel,
  NominationPanel,
  VoteCastPanel,
  VoteResultPanel,
  VoteSpeechPanel,
  VoteWaitPanel,
} from '../components/DayVotePanels';
import { PlayerFinalPanel } from '../components/FinalPanels';
import { GreetingPanel } from '../components/GreetingPanel';
import { MafiaTeamScreen } from '../components/MafiaTeam';
import { NightActionPanel } from '../components/NightActionPanel';
import { CitySleepPanel, MorningPanel } from '../components/NightPanels';
import { NoticeBanner } from '../components/Banners';
import { PlayerEntry } from '../components/PlayerEntry';
import { PlayerLobby } from '../components/PlayerLobby';
import { RemoteNotice } from '../components/RemoteNotice';
import {
  LastWordPanel,
  MafiaHintBanner,
  SpeechFeed,
} from '../components/SpeechFeed';
import { TopBar } from '../components/TopBar';
import { audioEngine, type AudioSnapshot } from '../lib/audio';
import {
  finalPhrases,
  victoryMusic,
  morningPhrases,
  remotePhaseAudio,
  voteResultPhrases,
} from '../lib/audio-scenario';
import { normalizeCode } from '../lib/format';
import { actionKindOfPhase, isMafiaRole, isNightStoryPhase } from '../lib/phases';
import {
  REMOTE_CARD_HINT,
  REMOTE_ENTRY_HINT,
  browserStorage,
  isRemotePlay,
  markCardHintShown,
  shouldShowCardHint,
} from '../lib/remote';
import { navigate, replaceUrl } from '../lib/router';
import {
  clearPlayerToken,
  loadLastNick,
  loadPlayerToken,
  saveLastNick,
  savePlayerToken,
} from '../lib/storage';
import { LobbySocket, type ConnectionStatus } from '../lib/socket';

const OFFLINE: ErrorPayload = {
  code: 'E_SERVER',
  message: 'Нет соединения с сервером. Проверьте сеть и попробуйте ещё раз.',
};

const EMPTY_CARD: PlayerCardState = {
  views: 0,
  limit: 3,
  granted: false,
  pending: false,
  canRequest: false,
  retryAfterMs: 0,
};

type PlayerPhase = 'boot' | 'entry' | 'lobby' | 'started';

interface PlayerPageProps {
  roomCode: string;
}

/** Вход, лобби и экран партии игрока: карта роли P-3 и «свои» P-6. */
export function PlayerPage({ roomCode }: PlayerPageProps) {
  const [initialCode] = useState(() => normalizeCode(roomCode));
  const [socket] = useState(
    () => new LobbySocket({ token: loadPlayerToken(initialCode), autoConnect: false }),
  );
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [phase, setPhase] = useState<PlayerPhase>('boot');
  const [room, setRoom] = useState<RoomStatePayload | null>(null);
  const [code, setCode] = useState(initialCode);
  const [error, setError] = useState<ErrorPayload | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [role, setRole] = useState<RoleAssignedPayload | null>(null);
  const [card, setCard] = useState<PlayerCardState | null>(null);
  const [mafiaTeam, setMafiaTeam] = useState<MafiaTeamPayload | null>(null);
  const [livePhase, setLivePhase] = useState<PhaseChangedPayload | null>(null);
  const [options, setOptions] = useState<ActionOptionsPayload | null>(null);
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);
  const [acceptedSeat, setAcceptedSeat] = useState<number | null>(null);
  const [check, setCheck] = useState<CheckResultPayload | null>(null);
  const [morning, setMorning] = useState<MorningResultPayload | null>(null);
  const [eliminated, setEliminated] = useState<PlayerEliminatedPayload | null>(null);
  const [selfOut, setSelfOut] = useState<PlayerEliminatedPayload | null>(null);
  const [voteState, setVoteState] = useState<VoteStatePayload | null>(null);
  const [voteResult, setVoteResult] = useState<VoteResultPayload | null>(null);
  const [voteSpeech, setVoteSpeech] = useState<VoteSpeechPayload | null>(null);
  const [nominations, setNominations] = useState<NominationsPayload | null>(null);
  const [defense, setDefense] = useState<DefensePayload | null>(null);
  const [nominating, setNominating] = useState(false);
  const [lastWord, setLastWord] = useState<LastWordPayload | null>(null);
  const [speeches, setSpeeches] = useState<SpeechPayload[]>([]);
  const [mafiaHint, setMafiaHint] = useState<MafiaHintPayload | null>(null);
  const [myVote, setMyVote] = useState<VoteCastPayload | null>(null);
  const [votedRound, setVotedRound] = useState<number | null>(null);
  const [daySpeaker, setDaySpeaker] = useState<number | null>(null);
  const [greetingTurn, setGreetingTurn] = useState<GreetingTurnPayload | null>(null);
  const [dayTurn, setDayTurn] = useState<DayTurnPayload | null>(null);
  const [aliveSnapshot, setAliveSnapshot] = useState<number[]>([]);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [casting, setCasting] = useState(false);
  const [finished, setFinished] = useState<GameFinishedPayload | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [audio, setAudio] = useState<AudioSnapshot>(() => audioEngine.state);
  const [cardHint, setCardHint] = useState(() => shouldShowCardHint(browserStorage()));
  const codeRef = useRef(initialCode);
  const roomRef = useRef<RoomStatePayload | null>(null);
  const audioPhaseRef = useRef<PhaseChangedPayload['phase'] | null>(null);
  const remoteRef = useRef(false);
  const cardRef = useRef<PlayerCardState | null>(null);
  const seatRef = useRef<number | null>(null);

  useEffect(() => {
    cardRef.current = card;
  }, [card]);

  useEffect(() => audioEngine.subscribe(setAudio), []);

  const applyState = useCallback((payload: RoomStatePayload) => {
    roomRef.current = payload;
    remoteRef.current = isRemotePlay(payload.settings.playMode);
    setRoom(payload);
    setCode(payload.code);
    codeRef.current = payload.code;
    seatRef.current = payload.me?.seat ?? null;
    setPhase(payload.game ? 'started' : 'lobby');
  }, []);

  useEffect(() => {
    let cancelled = false;
    const offStatus = socket.onStatus(setStatus);
    const offState = socket.on('room:state', (payload) => {
      if (!cancelled) {
        applyState(payload);
      }
    });
    const offStarted = socket.on('game:started', () => {
      if (!cancelled) {
        // Новая партия в той же комнате: финал прошлой больше не показываем.
        setFinished(null);
        setSelfOut(null);
        setVoteState(null);
        setVoteResult(null);
        setVoteSpeech(null);
        setNominations(null);
        setDefense(null);
        setLastWord(null);
        setSpeeches([]);
        setMafiaHint(null);
        setMyVote(null);
        setVotedRound(null);
        setMorning(null);
        setEliminated(null);
        setGreetingTurn(null);
        setDayTurn(null);
        setPhase('started');
      }
    });
    const offNewGame = socket.on('game:new', () => {
      if (cancelled) {
        return;
      }
      // Ведущий подтвердил итоги: P-11 закрывается, все возвращаются в P-2.
      audioEngine.stopVoice();
      audioEngine.stopMusic();
      setFinished(null);
      setSelfOut(null);
      setEliminated(null);
      setRole(null);
      setCard(null);
      setMafiaTeam(null);
      setLivePhase(null);
      setOptions(null);
      setSelectedSeat(null);
      setAcceptedSeat(null);
      setCheck(null);
      setMorning(null);
      setVoteState(null);
      setVoteResult(null);
      setVoteSpeech(null);
      setNominations(null);
      setDefense(null);
      setLastWord(null);
      setSpeeches([]);
      setMafiaHint(null);
      setMyVote(null);
      setVotedRound(null);
      setDaySpeaker(null);
      setGreetingTurn(null);
      setDayTurn(null);
      setPhase('lobby');
    });
    const offRole = socket.on('role:assigned', (payload) => {
      if (!cancelled) {
        setRole(payload);
      }
    });
    const offTeam = socket.on('mafia:team', (payload) => {
      if (!cancelled) {
        setMafiaTeam(payload);
      }
    });
    const offPhase = socket.on('phase:changed', (payload) => {
      if (!cancelled) {
        setLivePhase(payload);
        // Новая подфаза: прошлый выбор, ответ проверки и утро больше не актуальны.
        setOptions(null);
        setSelectedSeat(null);
        setAcceptedSeat(null);
        setCheck(null);
        if (payload.phase !== 'vote') {
          setVoteState(null);
          setVoteResult(null);
          setMyVote(null);
          setVotedRound(null);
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
        if (payload.phase !== 'mafia_shot') {
          setMafiaHint(null);
        }
        if (payload.phase !== 'day') {
          setDaySpeaker(null);
          setDayTurn(null);
        }
        if (payload.phase !== 'greeting') {
          setGreetingTurn(null);
        }
        if (payload.phase === 'night_intro') {
          setMorning(null);
          setEliminated(null);
          setAliveSnapshot([]);
        }
        // §4.6.5: в `remote` фразы и музыка звучат на каждом устройстве.
        const scenario = remotePhaseAudio(remoteRef.current, payload.phase, {
          roundNo: payload.roundNo,
          mafiaCount: roomRef.current?.compositionPreview.mafia ?? 1,
          previousPhase: audioPhaseRef.current,
        });
        audioPhaseRef.current = payload.phase;
        if (scenario !== null) {
          audioEngine.stopVoice();
          if (scenario.music === null) audioEngine.stopMusic();
          else if (scenario.music !== undefined) audioEngine.playMusic(scenario.music);
          if (scenario.phrases.length > 0) {
            audioEngine.playSequence(scenario.phrases, { gapMs: scenario.gapMs ?? 160, duck: true });
          }
        }
      }
    });
    const offOptions = socket.on('action:options', (payload) => {
      if (!cancelled) {
        setOptions(payload);
        setSelectedSeat(payload.selectedSeat);
        setAcceptedSeat(payload.selectedSeat);
      }
    });
    const offAccepted = socket.on('action:accepted', (payload) => {
      if (!cancelled) {
        setSelectedSeat(payload.targetSeat);
        setAcceptedSeat(payload.targetSeat);
      }
    });
    const offCheck = socket.on('check:result', (payload) => {
      if (!cancelled) {
        setCheck(payload);
      }
    });
    const offMorning = socket.on('morning:result', (payload) => {
      if (!cancelled) {
        setMorning(payload);
        // P08 объявлен при входе в утро; итог ночи — после короткой паузы.
        if (remoteRef.current) {
          window.setTimeout(() => {
            audioEngine.playSequence(morningPhrases(payload.killedSeat), {
              gapMs: 120,
              duck: true,
            });
          }, 2600);
        }
      }
    });
    const offEliminated = socket.on('player:eliminated', (payload) => {
      if (cancelled) {
        return;
      }
      setEliminated(payload);
      if (seatRef.current !== null && payload.seat === seatRef.current) {
        setSelfOut(payload);
      }
    });
    const offVoteState = socket.on('vote:state', (payload) => {
      if (!cancelled) {
        setVoteState(payload);
        if (payload.youVoted === true) {
          setVotedRound(payload.roundNo);
        }
      }
    });
    const offDaySpeaker = socket.on('day:speaker', (payload) => {
      if (!cancelled) {
        setDaySpeaker(payload.speakerSeat);
      }
    });
    const offGreetingTurn = socket.on('greeting:turn', (payload) => {
      if (cancelled) {
        return;
      }
      setGreetingTurn(payload);
      // Д-1: голосом объявляем номер игрока; в remote — на каждом устройстве.
      if (remoteRef.current && payload.mode === 'intro' && payload.speakerSeat !== null) {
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
      if (!cancelled) {
        setDayTurn(payload);
        // Снимок живых на день: нужен для выбора цели фраз чата в оправданиях
        // и последнем слове, когда очередь дня уже снята.
        setAliveSnapshot(payload.speakers);
      }
    });
    const offVoteResult = socket.on('vote:result', (payload) => {
      if (!cancelled) {
        setVoteResult(payload);
        if (remoteRef.current) {
          audioEngine.playSequence(voteResultPhrases(payload), { gapMs: 120, duck: true });
        }
      }
    });
    const offVoteSpeech = socket.on('vote:speech', (payload) => {
      if (!cancelled) {
        setVoteSpeech(payload);
        setLivePhase((current) =>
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
        setLivePhase((current) =>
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
      setLivePhase((current) =>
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
      if (remoteRef.current && payload.phraseIds.length > 0) {
        audioEngine.playSequence(payload.phraseIds, { gapMs: 120, duck: true });
      }
    });
    const offHint = socket.on('mafia:hint', (payload) => {
      if (!cancelled) {
        setMafiaHint(payload);
      }
    });
    const offFinished = socket.on('game:finished', (payload) => {
      if (!cancelled) {
        setFinished(payload);
        setLastWord(null);
        if (remoteRef.current) {
          audioEngine.playMusic(victoryMusic(payload.winner));
          audioEngine.playSequence(finalPhrases(payload.winner), { gapMs: 120, duck: true });
        }
      }
    });
    const offAborted = socket.on('game:aborted', () => {
      // P20 играет обработчик game:finished с winner='aborted'.
    });
    const offError = socket.onError((payload) => {
      if (cancelled) {
        return;
      }
      if (payload.code === 'E_FORBIDDEN' && payload.message.includes('удалил')) {
        clearPlayerToken(codeRef.current);
        socket.setToken(null);
        setRoom(null);
        setPhase('entry');
        setNotice('Ведущий удалил вас из комнаты. Можно войти снова.');
        return;
      }
      // Сохранённый токен мог устареть — вход покажется после загрузки сессии.
      if (payload.code === 'E_FORBIDDEN' && payload.message.toLowerCase().includes('токен')) {
        return;
      }
      setError(payload);
    });

    const boot = async (): Promise<void> => {
      socket.connect();
      const token = socket.getToken();
      if (!token) {
        setPhase('entry');
        return;
      }
      const connected = await socket.ensureConnected();
      if (cancelled) {
        return;
      }
      if (!connected) {
        setError(OFFLINE);
        setPhase('entry');
        return;
      }
      const result = await socket.playerResume();
      if (cancelled) {
        return;
      }
      if (result.ok) {
        applyState(result.data.state);
        setRole(result.data.role);
        setCard(result.data.card);
        setSelfOut(result.data.eliminated);
        return;
      }
      clearPlayerToken(codeRef.current);
      socket.setToken(null);
      setPhase('entry');
      setNotice('Сохранённая сессия не найдена — войдите в комнату заново.');
    };

    void boot();

    return () => {
      cancelled = true;
      offStatus();
      offState();
      offStarted();
      offNewGame();
      offRole();
      offTeam();
      offPhase();
      offOptions();
      offAccepted();
      offCheck();
      offMorning();
      offEliminated();
      offVoteState();
      offDaySpeaker();
      offGreetingTurn();
      offDayTurn();
      offVoteResult();
      offVoteSpeech();
      offNominations();
      offDefense();
      offLastWord();
      offSpeech();
      offHint();
      offFinished();
      offAborted();
      offError();
      socket.dispose();
    };
  }, [socket, applyState]);

  const join = async (inputCode: string, nick: string): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const connected = await socket.ensureConnected();
      if (!connected) {
        setError(OFFLINE);
        return;
      }
      const result = await socket.joinRoom(inputCode, nick);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      savePlayerToken(inputCode, result.data.playerToken);
      saveLastNick(nick);
      socket.setToken(result.data.playerToken);
      replaceUrl(`/play?room=${encodeURIComponent(inputCode)}`);
      applyState(result.data.state);
    } finally {
      setBusy(false);
    }
  };

  const leave = async (): Promise<void> => {
    setLeaving(true);
    const result = await socket.leaveRoom();
    setLeaving(false);
    clearPlayerToken(codeRef.current);
    socket.setToken(null);
    setRoom(null);
    setRole(null);
    setCard(null);
    setMafiaTeam(null);
    setLivePhase(null);
    setOptions(null);
    setSelectedSeat(null);
    setAcceptedSeat(null);
    setCheck(null);
    setMorning(null);
    setEliminated(null);
    setSelfOut(null);
    setVoteState(null);
    setVoteResult(null);
    setVoteSpeech(null);
    setNominations(null);
    setDefense(null);
    setLastWord(null);
    setSpeeches([]);
    setMafiaHint(null);
    setMyVote(null);
    setVotedRound(null);
    setGreetingTurn(null);
    setDayTurn(null);
    setFinished(null);
    setPhase('entry');
    audioEngine.stopAll();
    if (!result.ok) {
      setError(result.error);
      return;
    }
    navigate('/');
  };

  /** Показ карты подтверждает сервер (счётчик для ведущего); лимитов и разрешений нет. */
  const revealCard = useCallback(
    async (holdMs: number): Promise<boolean> => {
      const current = cardRef.current ?? EMPTY_CARD;
      const mode: CardViewMode = current.views === 0 ? 'first' : 'repeat';
      const result = await socket.cardReveal(mode, holdMs);
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      setError(null);
      const { views, limit } = result.data;
      setCard({
        ...(cardRef.current ?? EMPTY_CARD),
        views,
        limit,
        granted: false,
        pending: false,
        canRequest: false,
        retryAfterMs: 0,
      });
      return true;
    },
    [socket],
  );

  /** Этап 1.3.1: текущий говорящий сам передаёт слово дальше. */
  const passDayTurn = async (): Promise<void> => {
    setError(null);
    const result = await socket.dayPass();
    if (!result.ok) {
      setError(result.error);
    }
  };

  const submitAction = async (): Promise<void> => {
    if (!options || selectedSeat === null || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await socket.actionSubmit(selectedSeat, options.phaseId);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setAcceptedSeat(result.data.targetSeat);
  };

  /** Этап 1.3 (Д-8, Д-9): фраза чата комнаты в свою речь; ответ придёт событием `speech`. */
  const sendPhrase = async (phraseId: string, targetSeat: number | null): Promise<void> => {
    if (speechBusy) {
      return;
    }
    setSpeechBusy(true);
    setError(null);
    const result = await socket.speechPhrase(phraseId, targetSeat);
    setSpeechBusy(false);
    if (!result.ok) {
      setError(result.error);
    }
  };

  /** Выставление кандидатов в дне: пустой список — «воздержался». */
  const nominate = async (targetSeats: number[]): Promise<void> => {
    if (nominating) {
      return;
    }
    setNominating(true);
    setError(null);
    const result = await socket.dayNominate(targetSeats);
    setNominating(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNominations(result.data);
  };

  /** Голос с телефона: один на тур, повторно сервер вернёт `E_ALREADY_VOTED`. */
  const castBallot = async (targetSeat: number | null, abstain: boolean): Promise<void> => {
    if (!voteState || casting) {
      return;
    }
    const roundNo = voteState.roundNo;
    setCasting(true);
    setError(null);
    const result = await socket.castVote(roundNo, targetSeat, abstain);
    setCasting(false);
    if (!result.ok) {
      if (result.error.code === 'E_ALREADY_VOTED') {
        // Голос уже учтён (например, из второй вкладки) — не даём голосовать снова.
        setVotedRound(roundNo);
        return;
      }
      setError(result.error);
      return;
    }
    setMyVote(result.data);
    setVotedRound(result.data.roundNo);
  };

  const seat = room?.me?.seat ?? null;
  const nick =
    room && room.me ? (room.players.find((player) => player.id === room.me?.id)?.nick ?? '') : '';
  const remote = isRemotePlay(room?.settings.playMode);
  const dismissCardHint = (): void => {
    markCardHintShown(browserStorage());
    setCardHint(false);
  };
  const gamePhase = livePhase?.phase ?? room?.game?.phase ?? null;
  const cardState = card ?? EMPTY_CARD;
  const showAction =
    options !== null && gamePhase !== null && options.phase === gamePhase && actionKindOfPhase(gamePhase) !== null;
  const hideSleepForMafia =
    gamePhase === 'mafia_meet' && role !== null && isMafiaRole(role.role);
  const showLastWord = gamePhase === 'last_word';
  const selfShown = selfOut !== null && finished === null && !showLastWord;
  const votingMode = room?.settings.votingMode ?? 'host';
  const roundNo = livePhase?.roundNo ?? room?.game?.roundNo ?? 0;
  const canCastVote =
    votingMode === 'app' &&
    gamePhase === 'vote' &&
    voteState !== null &&
    !voteState.closed &&
    seat !== null &&
    voteState.voterSeats.includes(seat);
  const myVoteForRound =
    voteState !== null && myVote !== null && myVote.roundNo === voteState.roundNo ? myVote : null;
  const votedInRound = voteState !== null && votedRound === voteState.roundNo;

  // Этап 1.3 (Д-10): если по какой-то причине push `action:options` не дошёл,
  // сами запрашиваем опции ночного действия при входе в свою подфазу и ещё раз
  // с задержкой — интерфейс обновляется без перезагрузки страницы.
  const actionKind = actionKindOfPhase(gamePhase);
  const myActionPhase =
    actionKind !== null &&
    role !== null &&
    ((actionKind === 'mafia_shot' && isMafiaRole(role.role)) ||
      (actionKind === 'don_check' && role.role === 'don') ||
      (actionKind === 'sheriff_check' && role.role === 'sheriff') ||
      (actionKind === 'doctor_heal' && role.role === 'doctor'));
  const hasFreshOptions = options !== null && gamePhase !== null && options.phase === gamePhase;

  useEffect(() => {
    if (!myActionPhase || hasFreshOptions || !gamePhase) {
      return;
    }
    let cancelled = false;
    const pull = async (): Promise<void> => {
      const result = await socket.actionState();
      if (cancelled || !result.ok || !result.data) {
        return;
      }
      setOptions(result.data);
      setSelectedSeat(result.data.selectedSeat);
      setAcceptedSeat(result.data.selectedSeat);
    };
    void pull();
    const timer = window.setTimeout(() => void pull(), 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [myActionPhase, hasFreshOptions, gamePhase, socket, livePhase?.phaseId]);

  // Этап 1.3 (Д-8, Д-9): кому и когда доступен пульт фраз в свою речь.
  const aliveSeatsForChat =
    dayTurn?.speakers ??
    greetingTurn?.speakers ??
    voteState?.seats ??
    nominations?.aliveSeats ??
    (aliveSnapshot.length > 0
      ? aliveSnapshot
      : (room?.players ?? []).map((player) => player.seat));
  const chatNickBySeat =
    nominations?.nickBySeat ??
    voteState?.nickBySeat ??
    (room?.settings.playMode === 'remote'
      ? Object.fromEntries((room?.players ?? []).map((player) => [String(player.seat), player.nick]))
      : null);
  const canChat =
    seat !== null &&
    ((gamePhase === 'greeting' &&
      greetingTurn !== null &&
      ((greetingTurn.mode === 'intro' && greetingTurn.speakerSeat === seat) ||
        greetingTurn.mode === 'discussion')) ||
      gamePhase === 'day' ||
      (gamePhase === 'defense' && defense?.speakerSeat === seat) ||
      (gamePhase === 'vote_speech' && voteSpeech?.speakerSeat === seat) ||
      (gamePhase === 'last_word' && lastWord?.seat === seat));
  const chatTitle =
    gamePhase === 'defense'
      ? 'Ваше оправдание: выберите фразу'
      : gamePhase === 'vote_speech'
        ? 'Ваша оправдательная речь'
        : gamePhase === 'last_word'
          ? 'Ваше последнее слово'
          : gamePhase === 'greeting'
            ? 'Ваше представление'
            : 'Фраза в чат комнаты';

  return (
    <div className="app">
      <TopBar status={status} />
      <main className="page">
        {finished && <PlayerFinalPanel finished={finished} mySeat={seat} />}

        {!finished && phase === 'boot' && (
          <div className="panel loading-panel" role="status">
            <span className="spinner" aria-hidden="true" />
            <p>Входим в комнату…</p>
          </div>
        )}

        {!finished && phase === 'entry' && (
          <div className="stack">
            <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />
            <PlayerEntry
              initialCode={code}
              initialNick={loadLastNick()}
              busy={busy}
              error={error}
              onSubmit={(inputCode, inputNick) => void join(inputCode, inputNick)}
              onDismissError={() => setError(null)}
            />
            {status !== 'connected' && (
              <p className="hint hint-warn center">
                {status === 'connecting' ? 'Подключаемся к серверу…' : 'Нет связи с сервером.'}
              </p>
            )}
            <RemoteNotice hint={REMOTE_ENTRY_HINT} />
          </div>
        )}

        {!finished && phase === 'lobby' && room && (
          <PlayerLobby
            state={room}
            leaving={leaving}
            error={error}
            audio={audio}
            onReady={() => void audioEngine.unlock()}
            onLeave={() => void leave()}
            onDismissError={() => setError(null)}
          />
        )}

        {!finished && phase === 'started' && room && seat !== null && role && (
          <div className="stack">
            {error && (
              <div className="banner banner-error" role="alert">
                {error.message}
              </div>
            )}

            {check && (
              <CheckAnswerBanner check={check} onDismiss={() => setCheck(null)} />
            )}

            {gamePhase === 'mafia_shot' && <MafiaHintBanner hint={mafiaHint} />}

            {remote && cardHint && (
              <RemoteNotice hint={REMOTE_CARD_HINT} onDismiss={dismissCardHint} />
            )}

            <section className="panel game-strip" aria-label="Партия">
              <span className="eyebrow">Комната {room.code}</span>
              <span className="seat-highlight">Вы — №{seat}</span>
            </section>

            {selfShown ? (
              selfOut && <EliminatedPanel eliminated={selfOut} />
            ) : (
              <>
                {isNightStoryPhase(gamePhase) && showAction && options && (
                  <NightActionPanel
                    options={options}
                    selectedSeat={selectedSeat}
                    acceptedSeat={acceptedSeat}
                    highlight={room.settings.highlightAction}
                    busy={submitting}
                    onSelect={(value) => setSelectedSeat(value)}
                    onSubmit={() => void submitAction()}
                  />
                )}

                {isNightStoryPhase(gamePhase) && !showAction && !hideSleepForMafia && gamePhase && (
                  <CitySleepPanel
                    phase={gamePhase}
                    deadlineAt={livePhase?.deadlineAt ?? null}
                  />
                )}

                {gamePhase === 'greeting' && (
                  <GreetingPanel seat={seat} nick={nick} turn={greetingTurn} />
                )}

                {gamePhase === 'defense' && <DefensePanel defense={defense} mySeat={seat} />}

                {gamePhase === 'vote_speech' && (
                  <VoteSpeechPanel speech={voteSpeech} mySeat={seat} />
                )}

                {showLastWord && <LastWordPanel lastWord={lastWord} mySeat={seat} />}

                {(gamePhase === 'greeting' ||
                  gamePhase === 'day' ||
                  gamePhase === 'defense' ||
                  gamePhase === 'vote' ||
                  gamePhase === 'vote_speech' ||
                  gamePhase === 'last_word') && <SpeechFeed speeches={speeches} />}

                {canChat && (
                  <ChatPhrasePanel
                    mySeat={seat}
                    aliveSeats={aliveSeatsForChat}
                    nickBySeat={chatNickBySeat}
                    busy={speechBusy}
                    title={chatTitle}
                    onSend={(phraseId, targetSeat) => void sendPhrase(phraseId, targetSeat)}
                  />
                )}

                {gamePhase === 'morning' && (
                  <MorningPanel
                    result={morning}
                    eliminated={eliminated}
                    roundNo={roundNo}
                  />
                )}

                {gamePhase === 'day' && (
                  <DayPanel
                    roundNo={roundNo}
                    role={role.role}
                    morning={morning}
                    speakerSeat={daySpeaker}
                    dayTurn={dayTurn}
                    mySeat={seat}
                    onPass={() => void passDayTurn()}
                  />
                )}

                {gamePhase === 'day' && (
                  <NominationPanel
                    nominations={nominations}
                    mySeat={seat}
                    busy={nominating}
                    onNominate={(targetSeats) => void nominate(targetSeats)}
                  />
                )}

                {gamePhase === 'vote' &&
                  (voteState !== null ? (
                    voteState.closed ? (
                      voteResult !== null ? (
                        <VoteResultPanel result={voteResult} />
                      ) : (
                        <VoteWaitPanel
                          roundNo={voteState.roundNo}
                          note="Голосование закрыто — ждём итог."
                        />
                      )
                    ) : canCastVote && seat !== null ? (
                      <VoteCastPanel
                        roundNo={voteState.roundNo}
                        ballotNo={voteState.ballotNo}
                        doubleExile={voteState.doubleExile}
                        revote={voteState.revote ?? voteState.candidates !== null}
                        nominated={
                          voteState.revote === false && voteState.candidates !== null
                        }
                        mySeat={seat}
                        seats={voteState.candidates ?? voteState.seats}
                        deadlineAt={voteState.deadlineAt}
                        highlight={room.settings.highlightAction}
                        busy={casting}
                        voted={votedInRound}
                        accepted={myVoteForRound}
                        progress={{ voted: voteState.votedCount, total: voteState.total }}
                        nickBySeat={voteState.nickBySeat ?? null}
                        onCast={(targetSeat, abstain) => void castBallot(targetSeat, abstain)}
                      />
                    ) : (
                      <VoteWaitPanel
                        roundNo={voteState.roundNo}
                        progress={{ voted: voteState.votedCount, total: voteState.total }}
                        note={
                          (voteState.revote ?? voteState.candidates !== null)
                            ? 'В переголосовании голосуют все живые, выбрать можно только лидеров первого тура.'
                            : voteState.candidates !== null
                              ? 'Голосование идёт только по выставленным кандидатам.'
                              : null
                        }
                      />
                    )
                  ) : voteResult !== null && !voteResult.revote ? (
                    <VoteResultPanel result={voteResult} />
                  ) : (
                    <VoteWaitPanel
                      roundNo={voteResult?.roundNo ?? roundNo ?? 1}
                      note={
                        votingMode === 'host'
                          ? voteResult?.revote
                            ? 'Равенство — идёт переголосование среди лидеров.'
                            : null
                          : 'Получаем данные голосования…'
                      }
                    />
                  ))}

                {gamePhase === 'mafia_meet' && mafiaTeam && (
                  <MafiaTeamScreen
                    role={role.role}
                    teammates={mafiaTeam.teammates}
                    deadlineAt={mafiaTeam.deadlineAt}
                    selfSeat={seat}
                  />
                )}
              </>
            )}

            <CardPanel
              role={role.role}
              portraitSeed={`${room.game?.gameId ?? code}:${seat}`}
              roleName={role.roleName}
              seat={seat}
              nick={nick}
              views={cardState.views}
              onReveal={revealCard}
            />
          </div>
        )}

        {!finished && phase === 'started' && room && (seat === null || !role) && (
          <div className="stack">
            <section className="panel started-panel" aria-labelledby="player-started-title">
              <p className="eyebrow">Комната {room.code}</p>
              <h1 id="player-started-title">Партия началась</h1>
              <p className="muted">Получаем вашу роль и место. Это займёт мгновение.</p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
