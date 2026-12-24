/**
 * Живой стенд шага 9: новая партия в той же комнате.
 * Играет партию до победы города, подтверждает итоги `host:new_game`,
 * проверяет возврат игроков в лобби и сохранение мест, запускает вторую
 * партию, затем перезапускает сервер и убеждается, что финал больше не
 * всплывает при реконнекте. Остановить: Ctrl+C.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3126;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-new-game-live-')), 'mafia.db');

const timing = {
  nightIntroMs: 60_000,
  mafiaMeetMs: 60_000,
  mafiaShotMs: 60_000,
  donCheckMs: 60_000,
  sheriffCheckMs: 60_000,
  doctorHealMs: 60_000,
  nightResolveMs: 60_000,
  voteMs: 300_000,
};

const serverOptions = {
  staticDir: 'C:/AI/projects/mafia/apps/web/dist',
  mediaDir: 'C:/AI/projects/mafia/media',
  dbPath,
  gameTiming: timing,
};

const ack = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 8000);
    socket.emit(event, ...(payload === undefined ? [] : [payload]), (result) => {
      clearTimeout(timer);
      if (!result || result.ok !== true) {
        reject(new Error(`${event}: ${JSON.stringify(result)}`));
        return;
      }
      resolve(result.data);
    });
  });

const once = (socket, event, predicate = () => true, timeoutMs = 15_000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), timeoutMs);
    const handler = (payload) => {
      if (!predicate(payload)) {
        return;
      }
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });

const connect = async (base, token) => {
  const socket = io(base, {
    transports: ['websocket'],
    ...(token ? { auth: { token } } : {}),
  });
  await new Promise((resolve) => socket.once('connect', resolve));
  return socket;
};

let server = await createMafiaServer(serverOptions);
await server.listen(port);
let base = `http://127.0.0.1:${port}`;

const host = await connect(base);
const created = await ack(host, 'host:create');
const code = created.code;

const players = [];
for (let index = 1; index <= 5; index += 1) {
  const socket = await connect(base);
  const joined = await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  players.push({ socket, token: joined.playerToken, seat: index });
}
await ack(host, 'host:set_settings', { patch: { votingMode: 'host', playMode: 'local' } });
await ack(host, 'host:set_composition', { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 });
const seatsBefore = players.map((player) => player.seat);

/** Партия до победы города: мафию изгоняют первым голосованием. */
const playCityWin = async () => {
  const assignments = players.map((player) =>
    new Promise((resolve) => player.socket.once('role:assigned', resolve)),
  );
  await ack(host, 'host:start');
  const assigned = await Promise.all(assignments);
  const roles = assigned.map((payload, index) => ({ seat: index + 1, role: payload.role }));
  const mafiaSeat = roles.find((entry) => entry.role === 'mafia').seat;

  let phase = 'dealing';
  for (let step = 0; step < 24 && phase !== 'morning'; step += 1) {
    phase = (await ack(host, 'host:next')).phase;
  }
  await ack(host, 'host:next');
  const voteState = once(host, 'vote:state', (payload) => payload.roundNo === 1);
  await ack(host, 'host:next');
  await voteState;

  const finishedPromise = once(host, 'game:finished');
  await ack(host, 'host:vote_result', {
    roundNo: 1,
    votes: players.map((player) => ({
      voterSeat: player.seat,
      targetSeat: player.seat === mafiaSeat ? null : mafiaSeat,
    })),
  });
  return { finished: await finishedPromise, roles };
};

const first = await playCityWin();

const summaryOf = async (url) => {
  const response = await fetch(`${url}/api/games/${code}/summary`);
  return { status: response.status, body: await response.json() };
};
const summaryAfterFirst = await summaryOf(base);

// ---- host:new_game: возврат в лобби у всех ----
const playerNewGameEvent = once(players[0].socket, 'game:new');
const playerLobbyState = once(
  players[0].socket,
  'room:state',
  (payload) => payload.game === null,
);
const hostState = await ack(host, 'host:new_game');
await playerNewGameEvent;
const playerState = await playerLobbyState;

const playerResume = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout player:resume')), 8000);
  const resumedSocket = io(base, { transports: ['websocket'], auth: { token: players[0].token } });
  resumedSocket.once('connect', () => {
    resumedSocket.emit('player:resume', (result) => {
      clearTimeout(timer);
      resumedSocket.close();
      resolve(result);
    });
  });
});

const summaryAfterNewGame = await summaryOf(base);

// ---- вторая партия в той же комнате ----
const second = await playCityWin();
const summaryAfterSecond = await summaryOf(base);
// Подтверждаем и вторые итоги: после рестарта финал не должен всплывать.
await ack(host, 'host:new_game');

// ---- перезапуск: финал не всплывает ----
host.close();
for (const player of players) player.socket.close();
await server.close();

server = await createMafiaServer(serverOptions);
await server.listen(port);
base = `http://127.0.0.1:${port}`;
const hostAfterRestart = await connect(base, created.hostToken);
const hostEvents = [];
for (const event of ['game:finished', 'game:new']) {
  hostAfterRestart.on(event, () => hostEvents.push(event));
}
const resumeAfterRestart = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout host:resume')), 8000);
  hostAfterRestart.emit('host:resume', (result) => {
    clearTimeout(timer);
    resolve(result);
  });
});

await new Promise((resolve) => setTimeout(resolve, 300));

console.log(
  JSON.stringify(
    {
      code,
      dbPath,
      hostToken: created.hostToken,
      first: { gameId: first.finished.gameId, winner: first.finished.winner },
      newGame: {
        hostGame: hostState.game,
        hostStatus: hostState.status,
        seatsKept: JSON.stringify(hostState.players.map((p) => p.seat)) === JSON.stringify(seatsBefore),
        playerGame: playerState.game,
        playerSeatsKept:
          JSON.stringify(playerState.players.map((p) => p.seat)) === JSON.stringify(seatsBefore),
        resumeOk: playerResume.ok,
        resumeRole: playerResume.ok ? playerResume.data.role : null,
        resumeCard: playerResume.ok ? playerResume.data.card : null,
        resumeEliminated: playerResume.ok ? playerResume.data.eliminated : null,
        summaryGames: summaryAfterNewGame.body.games.length,
        summaryWinner: summaryAfterNewGame.body.games[0]?.winner ?? null,
      },
      second: {
        gameId: second.finished.gameId,
        winner: second.finished.winner,
        sameAsFirst: second.finished.gameId === first.finished.gameId,
        summaryGames: summaryAfterSecond.body.games.length,
        nicks: summaryAfterSecond.body.nicks.length,
      },
      restart: {
        ok: resumeAfterRestart.ok,
        game: resumeAfterRestart.ok ? resumeAfterRestart.data.state.game : 'error',
        finalEvents: hostEvents,
      },
    },
    null,
    2,
  ),
);

const checks = [
  ['new_game вернул лобби', hostState.game === null && hostState.status === 'open'],
  ['места сохранились у ведущего', JSON.stringify(hostState.players.map((p) => p.seat)) === JSON.stringify(seatsBefore)],
  ['игрок в лобби', playerState.game === null],
  ['места сохранились у игрока', JSON.stringify(playerState.players.map((p) => p.seat)) === JSON.stringify(seatsBefore)],
  ['роль/карта/выбывание сброшены', playerResume.ok && playerResume.data.role === null && playerResume.data.card === null && playerResume.data.eliminated === null],
  ['история первой партии на месте', summaryAfterNewGame.body.games.length === 1 && summaryAfterNewGame.body.games[0].winner === 'city'],
  ['вторая партия новая', second.finished.gameId !== first.finished.gameId && second.finished.winner === 'city'],
  ['история выросла до двух', summaryAfterSecond.body.games.length === 2],
  ['после рестарта лобби', resumeAfterRestart.ok && resumeAfterRestart.data.state.game === null],
  ['финал не всплывает', !hostEvents.includes('game:finished')],
];

const failed = checks.filter(([, ok]) => !ok);
console.log(
  '\n' + checks.map(([name, ok]) => `${ok ? 'OK  ' : 'FAIL'} ${name}`).join('\n'),
);
console.log(`\nОткрыть: ${base}/host  и  ${base}/r/${code}`);
console.log(`Токен ведущего для localStorage['mafia.host.token']: ${created.hostToken}`);

if (failed.length > 0) {
  throw new Error(`Провалено проверок: ${failed.map(([name]) => name).join(', ')}`);
}

if (process.env.LIVE_KEEP !== '1') {
  hostAfterRestart.close();
  await server.close();
  process.exit(0);
}

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});
