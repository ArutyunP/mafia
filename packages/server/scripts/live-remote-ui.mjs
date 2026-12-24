/**
 * Живой стенд удалённой игры для проверки в браузере (AC-25, UI-12):
 * комната в `remote` с голосованием с телефонов, 5 игроков-сокетов и место
 * для шестого — браузера. Когда браузер войдёт, ведущий начнёт партию и
 * доведёт её до ночного выбора, чтобы проверить подсказки и звук на устройстве.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3131;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-remote-ui-')), 'mafia.db');
const timing = {
  nightIntroMs: 120_000,
  mafiaMeetMs: 120_000,
  mafiaShotMs: 120_000,
  donCheckMs: 120_000,
  sheriffCheckMs: 120_000,
  doctorHealMs: 120_000,
  nightResolveMs: 120_000,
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

const connect = async () => {
  const socket = io(base, { transports: ['websocket'] });
  await new Promise((resolve) => socket.once('connect', resolve));
  return socket;
};

const host = await connect();
const created = await ack(host, 'host:create');
const code = created.code;

const players = [];
for (let index = 1; index <= 5; index += 1) {
  const socket = await connect();
  await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  players.push(socket);
}
await ack(host, 'host:set_settings', { patch: { playMode: 'remote', votingMode: 'app' } });

console.log(`READY ${base}/play?room=${code}`);
console.log(`HOST ${created.hostToken}`);
console.log(`ROOM ${code}`);

// Ждём шестого игрока (браузер), затем стартуем и доводим до ночного выбора.
let started = false;
host.on('room:state', (state) => {
  if (started || state.game || state.players.length < 6) {
    return;
  }
  started = true;
  setTimeout(async () => {
    try {
      await ack(host, 'host:start');
      console.log('STARTED');
      // Ночь ведёт ведущий: фазу держим 4 с, чтобы браузер успел показать
      // свой выбор и проиграть фразы (проверка remote в живом UI).
      for (let step = 0; step < 16; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const next = await ack(host, 'host:next');
        console.log(`PHASE ${next.phase} ${next.roundNo}`);
        if (next.phase === 'vote') {
          console.log('VOTE_OPEN');
          break;
        }
      }
    } catch (error) {
      console.error('START_FAILED', error instanceof Error ? error.message : error);
    }
  }, 6000);
});

process.on('SIGINT', async () => {
  host.close();
  for (const player of players) player.close();
  await server.close();
  process.exit(0);
});

// Не завершаемся: стенд живёт до Ctrl+C.
await new Promise(() => undefined);
