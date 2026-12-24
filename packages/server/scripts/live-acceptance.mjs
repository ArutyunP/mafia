/**
 * Приёмочный прогон шага 10: 8 игроков, полная партия до победы города,
 * проверка приватности, медиапакета, PWA-файлов и истории после финала.
 * Сервер собран (`pnpm -r build`), статика и медиа раздаются как в бою.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3128;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-acceptance-')), 'mafia.db');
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
const code = created.code;

const players = [];
for (let index = 1; index <= 8; index += 1) {
  const socket = await connect();
  const joined = await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  const events = [];
  socket.onAny((event, ...args) => events.push({ event, payload: args[0] }));
  players.push({ socket, token: joined.playerToken, seat: index, events });
}
await ack(host, 'host:set_settings', { patch: { votingMode: 'host', playMode: 'local', dayTimerSec: 60 } });

const assignments = players.map((player) =>
  new Promise((resolve) => player.socket.once('role:assigned', resolve)),
);
const started = await ack(host, 'host:start');
const assigned = await Promise.all(assignments);
const roles = assigned.map((payload, index) => ({ seat: index + 1, role: payload.role }));
let mafiaSeats = roles.filter((entry) => entry.role === 'mafia').map((entry) => entry.seat);
const composition = roles.reduce((acc, entry) => {
  acc[entry.role] = (acc[entry.role] ?? 0) + 1;
  return acc;
}, {});

let finished = null;
let rounds = 0;
while (!finished && rounds < 8) {
  rounds += 1;
  let phase = 'unknown';
  for (let step = 0; step < 30; step += 1) {
    phase = (await ack(host, 'host:next')).phase;
    if (phase === 'morning') {
      break;
    }
  }
  if (phase !== 'morning') {
    throw new Error(`не дошли до утра в раунде ${rounds}: ${phase}`);
  }
  await ack(host, 'host:next'); // день
  const voteReady = once(host, 'vote:state', (payload) => !payload.closed);
  await ack(host, 'host:next'); // голосование
  const voteState = await voteReady;
  const target = mafiaSeats.find((seat) => voteState.voterSeats.includes(seat)) ?? mafiaSeats[0];
  if (target === undefined) {
    throw new Error('живой мафии не осталось, а партия не завершена');
  }

  const finishPromise = once(host, 'game:finished', () => true, 6000).catch(() => null);
  await ack(host, 'host:vote_result', {
    roundNo: voteState.roundNo,
    votes: voteState.voterSeats.map((voterSeat) => ({
      voterSeat,
      targetSeat: voterSeat === target ? null : target,
    })),
  });
  const result = await finishPromise;
  if (result) {
    finished = result;
  } else {
    mafiaSeats = mafiaSeats.filter((seat) => seat !== target);
  }
}

if (!finished) {
  throw new Error('партия не завершилась за отведённые раунды');
}

// ---- HTTP и PWA ----
const health = await fetch(`${base}/health`);
const healthBody = await health.json();
const manifest = await fetch(`${base}/manifest.webmanifest`);
const manifestBody = await manifest.json();
const sw = await fetch(`${base}/sw.js`);
const icon = await fetch(`${base}/icons/icon-512.png`);
const mediaManifest = await fetch(`${base}/media/manifest.json`);
const redirect = await fetch(`${base}/r/${code}`, { redirect: 'manual' });
const summary = await fetch(`${base}/api/games/${code}/summary`);
const summaryBody = await summary.json();
const html = await fetch(`${base}/host`);

// ---- Приватность (AC-02): чужих ролей в потоке нет ----
const rolePattern = /"(role|teammates|roles)"\s*:/;
const leaks = [];
for (const player of players) {
  for (const event of player.events) {
    if (event.event === 'role:assigned' || event.event === 'game:finished' || event.event === 'mafia:team') {
      continue;
    }
    if (event.payload && rolePattern.test(JSON.stringify(event.payload))) {
      leaks.push({ seat: player.seat, event: event.event, payload: event.payload });
    }
  }
}
const ownAssignments = players.map(
  (player) => player.events.filter((event) => event.event === 'role:assigned').length,
);

const checks = [
  ['в комнате 8 игроков', started.players.length === 8],
  ['состав 2 мафии / шериф / доктор / 4 мирных',
    composition.mafia === 2 && composition.sheriff === 1 && composition.doctor === 1 && composition.civilian === 4],
  ['каждый получил ровно одну роль', ownAssignments.every((count) => count === 1)],
  ['победа города', finished.winner === 'city'],
  ['в финале роли всех восьмерых', finished.roles.length === 8],
  ['чужих ролей в потоке нет (AC-02)', leaks.length === 0],
  ['/health 200 и media ок', health.status === 200 && healthBody.status === 'ok' && healthBody.media === 'ok'],
  ['/health считает комнаты', healthBody.rooms === 1],
  ['манифест PWA отдаётся', manifest.status === 200 && manifestBody.display === 'standalone' && manifestBody.icons.length === 3],
  ['sw.js отдаётся', sw.status === 200 && (await sw.text()).includes('mafia-v1')],
  ['иконка 512 отдаётся', icon.status === 200 && (await icon.arrayBuffer()).byteLength > 1000],
  ['медиапакет отдаётся', mediaManifest.status === 200],
  ['/r/:code редиректит на /play', redirect.status === 302 && redirect.headers.get('location') === `/play?room=${code}`],
  ['/host отдаёт оболочку', html.status === 200 && (await html.text()).includes('manifest.webmanifest')],
  ['история партии доступна', summary.status === 200 && summaryBody.games.length === 1 && summaryBody.games[0].winner === 'city'],
];

console.log(
  JSON.stringify(
    {
      code,
      dbPath,
      gameId: finished.gameId,
      winner: finished.winner,
      composition,
      rounds,
      durationSec: finished.durationSec,
      hostToken: created.hostToken,
      health: healthBody,
      summaryGames: summaryBody.games.length,
      summaryNicks: summaryBody.nicks.length,
      leaks,
      leakedRoles: leaks.length,
      ownAssignments,
    },
    null,
    2,
  ),
);

console.log('\n' + checks.map(([name, ok]) => `${ok ? 'OK  ' : 'FAIL'} ${name}`).join('\n'));
console.log(`\nОткрыть: ${base}/host  и  ${base}/r/${code}`);
console.log(`Токен ведущего: ${created.hostToken}`);

const failed = checks.filter(([, ok]) => !ok);
if (failed.length > 0) {
  throw new Error(`Провалено проверок: ${failed.map(([name]) => name).join(', ')}`);
}

if (process.env.LIVE_KEEP !== '1') {
  host.close();
  for (const player of players) player.socket.close();
  await server.close();
  process.exit(0);
}

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});
