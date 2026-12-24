/**
 * Стенд для ручной проверки шага 9 в браузере: играет партию до победы города
 * и оставляет сервер на финальном экране (итоги не подтверждены), чтобы нажать
 * «Новая партия» руками на /host. Остановить: Ctrl+C.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3127;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-new-game-ui-')), 'mafia.db');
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

const server = await createMafiaServer({
  staticDir: 'C:/AI/projects/mafia/apps/web/dist',
  mediaDir: 'C:/AI/projects/mafia/media',
  dbPath,
  gameTiming: timing,
});
await server.listen(port);
const base = `http://127.0.0.1:${port}`;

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
const once = (socket, event, predicate = () => true) =>
  new Promise((resolve) => {
    const handler = (payload) => {
      if (!predicate(payload)) {
        return;
      }
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
const connect = async (token) => {
  const socket = io(base, {
    transports: ['websocket'],
    ...(token ? { auth: { token } } : {}),
  });
  await new Promise((resolve) => socket.once('connect', resolve));
  return socket;
};

const host = await connect();
const created = await ack(host, 'host:create');
const players = [];
for (let index = 1; index <= 5; index += 1) {
  const socket = await connect();
  const joined = await ack(socket, 'room:join', { code: created.code, nick: `Игрок${index}` });
  players.push({ socket, token: joined.playerToken, seat: index });
}
await ack(host, 'host:set_settings', { patch: { votingMode: 'host', playMode: 'local' } });
await ack(host, 'host:set_composition', { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 });

const assignments = players.map((player) =>
  new Promise((resolve) => player.socket.once('role:assigned', resolve)),
);
await ack(host, 'host:start');
const roles = (await Promise.all(assignments)).map((payload, index) => ({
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
await voteState;
const finished = once(host, 'game:finished');
await ack(host, 'host:vote_result', {
  roundNo: 1,
  votes: players.map((player) => ({
    voterSeat: player.seat,
    targetSeat: player.seat === mafiaSeat ? null : mafiaSeat,
  })),
});
await finished;

console.log(`Открыть: ${base}/host  и  ${base}/r/${created.code}`);
console.log(`host: localStorage['mafia.host.token'] = '${created.hostToken}'`);
console.log(`player 1: localStorage['mafia.player.token'] = '${players[0].token}'`);

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});
