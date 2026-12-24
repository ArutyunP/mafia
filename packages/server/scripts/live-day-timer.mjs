/**
 * Живой стенд шага 7: таймер речи и медиапакет.
 * Поднимает сервер с собранным клиентом и медиа, прогоняет день с таймером
 * на 10 секунд, проверяет `day:timer` (ведущий) и `day:speaker` (игроки),
 * затем держит сервер, чтобы страницы можно было открыть руками.
 * Остановить: Ctrl+C.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3123;
const server = await createMafiaServer({
  staticDir: 'C:/AI/projects/mafia/apps/web/dist',
  mediaDir: 'C:/AI/projects/mafia/media',
  dbPath: join(mkdtempSync(join(tmpdir(), 'mafia-day-timer-')), 'mafia.db'),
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

const manifest = await fetch(`${base}/media/manifest.json`);
const manifestBody = await manifest.json();
const sampleFile = manifestBody.phrases.P02.file;
const sample = await fetch(`${base}/media/${sampleFile}`, { method: 'HEAD' });
console.log(
  JSON.stringify(
    {
      media: {
        manifestStatus: manifest.status,
        cacheControl: manifest.headers.get('cache-control'),
        version: manifestBody.version,
        sampleFile,
        sampleStatus: sample.status,
        sampleType: sample.headers.get('content-type'),
      },
    },
    null,
    2,
  ),
);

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
await ack(host, 'host:set_settings', { patch: { dayTimerSec: 10 } });
await ack(host, 'host:set_composition', { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 });

const assignments = players.map((player) =>
  new Promise((resolve) => player.socket.once('role:assigned', resolve)),
);
await ack(host, 'host:start');
const roles = await Promise.all(assignments);

let phase = 'dealing';
while (phase !== 'day') {
  const next = await ack(host, 'host:next');
  phase = next.phase;
}

const speakerEvents = [];
for (const player of players) {
  player.socket.on('day:speaker', (payload) => speakerEvents.push({ seat: player.seat, ...payload }));
}

const expired = once(host, 'day:timer', (payload) => payload.expired === true);
const firstHostTimer = once(host, 'day:timer', (payload) => payload.speakerSeat === 1);
const first = await ack(host, 'day:timer:start', { playerId: null });
await firstHostTimer;
const stopped = await ack(host, 'day:timer:stop');
const secondHostTimer = once(host, 'day:timer', (payload) => payload.speakerSeat === 2);
const second = await ack(host, 'day:timer:start', { playerId: null });
await secondHostTimer;
const expiredPayload = await expired;

console.log(
  JSON.stringify(
    {
      code,
      hostToken: created.hostToken,
      players: players.map((player, index) => ({
        seat: player.seat,
        token: player.token,
        role: roles[index].role,
      })),
      timer: {
        first,
        stopped,
        second,
        expired: expiredPayload,
        playerSpeakers: speakerEvents,
      },
    },
    null,
    2,
  ),
);
console.log(`Открыть: ${base}/host  и  ${base}/r/${code}`);
console.log('Звук: нажмите «Включить звук» на пульте ведущего.');

process.on('SIGINT', async () => {
  host.close();
  for (const player of players) player.socket.close();
  await server.close();
  process.exit(0);
});
