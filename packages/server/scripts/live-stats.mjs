/**
 * Живой стенд шага 8: история комнаты и переживание рестарта (AC-16).
 * Поднимает сервер, играет партию до победы города, читает сводку по HTTP,
 * перезапускает сервер с той же БД и сверяет сводку. Затем держит сервер,
 * чтобы страницы можно было открыть руками. Остановить: Ctrl+C.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3124;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-stats-live-')), 'mafia.db');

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

const connect = async (base) => {
  const socket = io(base, { transports: ['websocket'] });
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

const assignments = players.map((player) =>
  new Promise((resolve) => player.socket.once('role:assigned', resolve)),
);
await ack(host, 'host:start');
const assigned = await Promise.all(assignments);
const roles = assigned.map((payload, index) => ({
  seat: index + 1,
  role: payload.role,
}));
const mafiaSeat = roles.find((entry) => entry.role === 'mafia').seat;

let phase = 'dealing';
for (let step = 0; step < 24 && phase !== 'morning'; step += 1) {
  phase = (await ack(host, 'host:next')).phase;
}
await ack(host, 'host:next');
const voteState = once(host, 'vote:state', (payload) => payload.roundNo === 1);
await ack(host, 'host:next');

const finishedPromise = once(host, 'game:finished');
await ack(host, 'host:vote_result', {
  roundNo: 1,
  votes: players.map((player) => ({
    voterSeat: player.seat,
    targetSeat: player.seat === mafiaSeat ? null : mafiaSeat,
  })),
});
const finished = await finishedPromise;

const summaryOf = async (url) => {
  const response = await fetch(`${url}/api/games/${code}/summary`);
  return { status: response.status, body: await response.json() };
};
const nickOf = async (url, nick) => {
  const response = await fetch(`${url}/api/nick/${encodeURIComponent(nick)}/stats`);
  return { status: response.status, body: await response.json() };
};

const before = await summaryOf(base);
const nickBefore = await nickOf(base, 'Игрок1');
console.log(
  JSON.stringify(
    {
      code,
      dbPath,
      hostToken: created.hostToken,
      roles,
      finished,
      summaryStatus: before.status,
      games: before.body.games,
      nicks: before.body.nicks,
      nickStatus: nickBefore.status,
      nick: nickBefore.body,
    },
    null,
    2,
  ),
);

// AC-16: перезапуск с той же БД не теряет итоги.
host.close();
for (const player of players) player.socket.close();
await server.close();

server = await createMafiaServer(serverOptions);
await server.listen(port);
base = `http://127.0.0.1:${port}`;
const after = await summaryOf(base);
const nickAfter = await nickOf(base, 'Игрок1');
const same = JSON.stringify(after.body) === JSON.stringify(before.body);
console.log(
  JSON.stringify(
    {
      restart: {
        status: after.status,
        sameSummary: same,
        games: after.body.games.length,
        nick: nickAfter.body,
      },
    },
    null,
    2,
  ),
);
if (!same || after.status !== 200) {
  throw new Error('AC-16 не выполнен: сводка после рестарта отличается');
}

console.log(`Открыть: ${base}/host  и  ${base}/r/${code}`);
console.log(`Токен ведущего для localStorage['mafia.host.token']: ${created.hostToken}`);

if (process.env.LIVE_KEEP !== '1') {
  await server.close();
  process.exit(0);
}

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});
