/**
 * Живой прогон шага 5: полная партия до финала через собранный сервер.
 * Ведущий вводит голоса по номерам; игроки видят только итоги.
 * Запуск: node scripts/smoke-day.mjs
 */
import { io } from 'socket.io-client';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const dir = mkdtempSync(join(tmpdir(), 'mafia-smoke-'));
const dbPath = join(dir, 'mafia.db');
const port = 3121;

const server = await createMafiaServer({
  staticDir: 'C:/AI/projects/mafia/apps/web/dist',
  dbPath,
  gameTiming: {
    nightIntroMs: 200,
    mafiaMeetMs: 200,
    mafiaShotMs: 200,
    donCheckMs: 200,
    sheriffCheckMs: 200,
    doctorHealMs: 200,
    nightResolveMs: 200,
    voteMs: 60000,
  },
});
await server.listen(port);

const base = `http://127.0.0.1:${port}`;
const log = (...args) => console.log(...args);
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

function once(socket, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`нет события ${event}`)), 20000);
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

const host = io(base, { transports: ['websocket'] });
await new Promise((resolve) => host.once('connect', resolve));

const created = await ack(host, 'host:create');
const code = created.code;
log('Комната:', code);

const players = [];
for (let index = 1; index <= 5; index += 1) {
  const socket = io(base, { transports: ['websocket'] });
  await new Promise((resolve) => socket.once('connect', resolve));
  const joined = await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  socket.token = joined.playerToken;
  players.push({ socket, seat: index });
}

await ack(host, 'host:set_composition', {
  mafia: 1,
  don: 0,
  sheriff: 1,
  doctor: 1,
  civilian: 2,
});

const roleAssignments = players.map((player) => once(player.socket, 'role:assigned'));
const startedPromise = players.map((player) => once(player.socket, 'game:started'));
await ack(host, 'host:start');
const roles = await Promise.all(roleAssignments);
await Promise.all(startedPromise);
for (const [index, player] of players.entries()) {
  player.role = roles[index].role;
}
log('Роли выданы:', roles.map((item, index) => `${index + 1}:${item.role}`).join(' '));

const finishedPromise = once(host, 'game:finished');

// Доводим партию кнопкой «Дальше» до дня, затем голосуем.
let guard = 0;
let phase = '';
while (phase !== 'day' && guard < 20) {
  guard += 1;
  const next = await ack(host, 'host:next');
  phase = next.phase;
  log('Фаза:', phase, 'раунд', next.roundNo);
}
if (phase !== 'day') throw new Error('не дошли до дня');

let playerVoteStates = 0;
players.forEach((player) => {
  player.socket.on('vote:state', () => {
    playerVoteStates += 1;
  });
});

const voteStatePromise = once(host, 'vote:state');
await ack(host, 'host:next'); // голосование
const voteState = await voteStatePromise;
await new Promise((resolve) => setTimeout(resolve, 400));
log('Тур:', voteState.roundNo, 'живых:', voteState.voterSeats.join(','));
if (playerVoteStates > 0) log('warning: игрокам ушёл vote:state в host-режиме');
else log('Приватность ок: игрокам vote:state не уходит');

const mafiaSeat = roles.findIndex((item) => item.role === 'mafia') + 1;
const ballots = voteState.voterSeats.map((seat) => ({
  voterSeat: seat,
  targetSeat: seat === mafiaSeat ? null : mafiaSeat,
}));

const eliminatedPromise = once(players[0].socket, 'player:eliminated');
const result = await ack(host, 'host:vote_result', { roundNo: voteState.roundNo, votes: ballots });
log('Итог:', JSON.stringify(result));

const eliminated = await eliminatedPromise;
log('Выбыл:', eliminated.seat, eliminated.cause);

const finished = await finishedPromise;
log('Финал:', finished.winner, 'длительность', finished.durationSec, 'с');
log('Роли в финале:', finished.roles.map((row) => `${row.seat}:${row.role}`).join(' '));

const reconnectedHost = io(base, { transports: ['websocket'], auth: { token: created.hostToken } });
await new Promise((resolve) => reconnectedHost.once('connect', resolve));
const hostFinal = once(reconnectedHost, 'game:finished');
const resumedFinal = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('host:resume без ответа')), 7000);
  reconnectedHost.emit('host:resume', (result) => {
    clearTimeout(timer);
    if (!result?.ok) {
      reject(new Error(`host:resume: ${JSON.stringify(result)}`));
      return;
    }
    resolve(result.data);
  });
});
const finalAfterResume = await hostFinal;
log('Реконнект ведущего:', 'state.game =', resumedFinal.state.game, ', финал:', finalAfterResume.winner);

const eliminatedPlayer = players.find((player) => player.seat === eliminated.seat);
const resumedPlayerSocket = io(base, {
  transports: ['websocket'],
  auth: { token: eliminatedPlayer.socket.token },
});
await new Promise((resolve) => resumedPlayerSocket.once('connect', resolve));
const playerFinal = once(resumedPlayerSocket, 'game:finished');
const playerResume = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('player:resume без ответа')), 7000);
  resumedPlayerSocket.emit('player:resume', (result) => {
    clearTimeout(timer);
    if (!result?.ok) {
      reject(new Error(`player:resume: ${JSON.stringify(result)}`));
      return;
    }
    resolve(result.data);
  });
});
const finalAfterPlayerResume = await playerFinal;
log(
  'Реконнект выбывшего:',
  'game =',
  playerResume.game,
  ', выбывание =',
  JSON.stringify(playerResume.eliminated),
  ', финал:',
  finalAfterPlayerResume.winner,
);
resumedPlayerSocket.close();

for (const player of players) player.socket.close();
reconnectedHost.close();
host.close();
await server.close();
rmSync(dir, { recursive: true, force: true });
log('Готово');
