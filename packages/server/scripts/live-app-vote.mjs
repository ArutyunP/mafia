/**
 * Живой стенд шага 6: комната в режиме `app`, доведённая до голосования.
 * Держит сервер запущенным; печатает код, токен ведущего, места и роли.
 * Остановить: Ctrl+C.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3122;
const server = await createMafiaServer({
  staticDir: 'C:/AI/projects/mafia/apps/web/dist',
  dbPath: join(mkdtempSync(join(tmpdir(), 'mafia-app-vote-')), 'mafia.db'),
  gameTiming: {
    nightIntroMs: 60_000,
    mafiaMeetMs: 60_000,
    mafiaShotMs: 60_000,
    donCheckMs: 60_000,
    sheriffCheckMs: 60_000,
    doctorHealMs: 60_000,
    nightResolveMs: 60_000,
    voteMs: 300_000,
  },
});
await server.listen(port);
const base = `http://127.0.0.1:${port}`;

const ack = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 7000);
    socket.emit(event, ...(payload === undefined ? [] : [payload]), (result) => {
      clearTimeout(timer);
      if (!result || result.ok !== true) {
        reject(new Error(`${event}: ${JSON.stringify(result)}`));
        return;
      }
      resolve(result.data);
    });
  });

const host = io(base, { transports: ['websocket'] });
await new Promise((resolve) => host.once('connect', resolve));
const created = await ack(host, 'host:create');
const code = created.code;

const players = [];
for (let index = 1; index <= 5; index += 1) {
  const socket = io(base, { transports: ['websocket'] });
  await new Promise((resolve) => socket.once('connect', resolve));
  const joined = await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  players.push({ socket, token: joined.playerToken, seat: index });
}
await ack(host, 'host:set_settings', { patch: { votingMode: 'app' } });
await ack(host, 'host:set_composition', {
  mafia: 1,
  don: 0,
  sheriff: 1,
  doctor: 1,
  civilian: 2,
});

const assignments = players.map(
  (player) => new Promise((resolve) => player.socket.once('role:assigned', resolve)),
);
await ack(host, 'host:start');
const roles = await Promise.all(assignments);

let phase = '';
while (phase !== 'day') {
  const next = await ack(host, 'host:next');
  phase = next.phase;
}
const voteState = new Promise((resolve) => host.once('vote:state', resolve));
await ack(host, 'host:next'); // голосование
const state = await voteState;

console.log(
  JSON.stringify(
    {
      code,
      hostToken: created.hostToken,
      roundNo: state.roundNo,
      deadlineAt: state.deadlineAt,
      players: players.map((player, index) => ({
        seat: player.seat,
        token: player.token,
        role: roles[index].role,
      })),
    },
    null,
    2,
  ),
);
console.log(`Открыть: ${base}/host  и  ${base}/r/${code}`);

process.on('SIGINT', async () => {
  host.close();
  for (const player of players) player.socket.close();
  await server.close();
  process.exit(0);
});
