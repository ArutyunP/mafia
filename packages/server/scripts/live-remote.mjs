/**
 * Приёмочный прогон удалённой игры (§4.4, AC-25, К-23, К-24):
 * 6 игроков в `playMode='remote'`, голосование с телефонов, ночные действия по
 * номерам с никами, партия до победы города. Плюс проверка, что в `remote`
 * нельзя включить голосование ведущим (К-24) и что чужих ролей в потоке нет.
 */
import { io } from 'socket.io-client';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMafiaServer } from '../dist/server.js';

const port = 3130;
const dbPath = join(mkdtempSync(join(tmpdir(), 'mafia-remote-')), 'mafia.db');
const timing = {
  nightIntroMs: 60_000,
  mafiaMeetMs: 60_000,
  mafiaShotMs: 60_000,
  donCheckMs: 60_000,
  sheriffCheckMs: 60_000,
  doctorHealMs: 60_000,
  nightResolveMs: 60_000,
  voteMs: 120_000,
};

const server = await createMafiaServer({ staticDir: null, dbPath, gameTiming: timing });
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

/** Ждём событие или сдаёмся через `timeoutMs`. */
const once = (socket, event, predicate = () => true, timeoutMs = 12_000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout ${event}`));
    }, timeoutMs);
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

/** Ждём значение из накопителя событий: их можно поймать только подпиской заранее. */
const until = async (read, label, timeoutMs = 12_000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = read();
    if (value !== null && value !== undefined) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`не дождались: ${label}`);
};

const host = await connect();
const created = await ack(host, 'host:create');
const code = created.code;

const players = [];
for (let index = 1; index <= 6; index += 1) {
  const socket = await connect();
  await ack(socket, 'room:join', { code, nick: `Игрок${index}` });
  const events = [];
  socket.onAny((event, ...args) => events.push({ event, payload: args[0] }));
  players.push({ socket, seat: index, nick: `Игрок${index}`, events });
}

const nightOptions = [];
for (const player of players) {
  player.socket.on('action:options', (payload) => {
    nightOptions.push({ seat: player.seat, payload });
  });
}

// К-24: в удалённой игре голосование только с телефонов.
let modeConflict = null;
try {
  await ack(host, 'host:set_settings', { patch: { playMode: 'remote', votingMode: 'host' } });
} catch (error) {
  modeConflict = error instanceof Error ? error.message : String(error);
}
await ack(host, 'host:set_settings', { patch: { playMode: 'remote', votingMode: 'app' } });

const assignments = players.map((player) => once(player.socket, 'role:assigned'));
const started = await ack(host, 'host:start');
const assigned = await Promise.all(assignments);
const roles = assigned.map((payload, index) => ({ seat: index + 1, role: payload.role }));
const roleBySeat = new Map(roles.map((entry) => [entry.seat, entry.role]));
let mafiaSeats = roles.filter((entry) => entry.role === 'mafia').map((entry) => entry.seat);
const composition = roles.reduce((acc, entry) => {
  acc[entry.role] = (acc[entry.role] ?? 0) + 1;
  return acc;
}, {});

let finished = null;
host.on('game:finished', (payload) => {
  finished = payload;
});
const mornings = [];
host.on('morning:result', (payload) => mornings.push(payload));

const alive = new Set(players.map((player) => player.seat));
const eliminated = [];
const voteResults = [];
const voteStates = [];
host.on('vote:state', (payload) => voteStates.push(payload));
let rounds = 0;

/** Все живые голосуют: город валит мафию, мафия — другую доступную цель. */
const castAll = async (state) => {
  const candidates = state.candidates ?? state.seats;
  for (const player of players) {
    if (!state.voterSeats.includes(player.seat)) {
      continue;
    }
    const preferred = mafiaSeats.find(
      (seat) => candidates.includes(seat) && seat !== player.seat,
    );
    const target = preferred ?? candidates.find((seat) => seat !== player.seat);
    if (target === undefined) {
      continue;
    }
    try {
      await ack(player.socket, 'vote:cast', {
        roundNo: state.roundNo,
        targetSeat: target,
        abstain: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/E_ALREADY_VOTED|E_VOTE_CLOSED|E_VOTER_NOT_ALLOWED/.test(message)) {
        throw error;
      }
    }
  }
};

/** Тур голосования: голоса с телефонов и закрытие ведущим (Г-7). */
const runVoteTour = async (state) => {
  const resultPromise = once(host, 'vote:result', (payload) => payload.roundNo === state.roundNo);
  await castAll(state);
  await ack(host, 'vote:close', { roundNo: state.roundNo });
  return resultPromise;
};

while (!finished && rounds < 6) {
  rounds += 1;
  const morningIndex = mornings.length;
  let phase = 'unknown';
  for (let step = 0; step < 30; step += 1) {
    const advanced = await ack(host, 'host:next');
    phase = advanced.phase;
    if (phase === 'mafia_shot') {
      // Актор отвечает в открытой подфазе: номера приходят вместе с никами.
      const shot = await until(
        () =>
          nightOptions.find(
            (entry) =>
              entry.payload.phase === 'mafia_shot' &&
              entry.payload.phaseId.endsWith(`:${rounds}:mafia_shot`) &&
              entry.payload.nickBySeat !== null,
          ) ?? null,
        `action:options мафии в раунде ${rounds}`,
      );
      if (shot.payload.selectedSeat === null) {
        // Бьём только город: мафия своих не трогает.
        const target = [...alive].find(
          (seat) => seat !== shot.seat && roleBySeat.get(seat) !== 'mafia',
        );
        await ack(players[shot.seat - 1].socket, 'action:submit', {
          phaseId: shot.payload.phaseId,
          targetSeat: target,
        });
      }
    }
    if (phase === 'morning') {
      break;
    }
  }
  if (phase !== 'morning') {
    throw new Error(`не дошли до утра в раунде ${rounds}: ${phase}`);
  }
  const morning = await until(() => mornings[morningIndex] ?? null, 'morning:result');
  if (morning.killedSeat !== null) {
    alive.delete(morning.killedSeat);
    eliminated.push({ seat: morning.killedSeat, by: 'night', roundNo: rounds });
  }

  // Ночное действие в remote: актор получает номера вместе с никами.
  const shot = nightOptions.find(
    (entry) =>
      entry.payload.phase === 'mafia_shot' &&
      entry.payload.phaseId.endsWith(`:${rounds}:mafia_shot`) &&
      entry.payload.nickBySeat !== null,
  );
  if (shot === undefined) {
    throw new Error(`мафия не получила action:options с никами в раунде ${rounds}`);
  }

  await ack(host, 'host:next'); // день
  const votePromise = once(host, 'vote:state', (payload) => !payload.closed);
  await ack(host, 'host:next'); // голосование
  const voteState = await votePromise;
  voteStates.push(voteState);

  let result = await runVoteTour(voteState);
  if (result.revote) {
    // Равенство: переголосование только среди лидеров, тур №2.
    const revoteState = await until(
      () =>
        voteStates.find(
          (state) => state.roundNo === 2 && state.candidates !== null && !state.closed,
        ) ?? null,
      'переголосование',
    );
    result = await runVoteTour(revoteState);
  }
  voteResults.push(result);
  if (result.eliminatedSeat !== null) {
    alive.delete(result.eliminatedSeat);
    mafiaSeats = mafiaSeats.filter((seat) => seat !== result.eliminatedSeat);
    eliminated.push({ seat: result.eliminatedSeat, by: 'vote', roundNo: rounds });
  }
}

if (!finished) {
  throw new Error('партия не завершилась за отведённые раунды');
}

// ---- Приватность (AC-02) ----
const rolePattern = /"(role|teammates|roles)"\s*:/;
const leaks = [];
for (const player of players) {
  for (const event of player.events) {
    if (['role:assigned', 'game:finished', 'mafia:team'].includes(event.event)) {
      continue;
    }
    if (event.payload && rolePattern.test(JSON.stringify(event.payload))) {
      leaks.push({ seat: player.seat, event: event.event });
    }
  }
}

const actorSeats = [...new Set(nightOptions.map((entry) => entry.seat))].sort((a, b) => a - b);
const actorRoles = actorSeats.map((seat) => roleBySeat.get(seat));
const namedRoles = [...roleBySeat.entries()]
  .filter(([, role]) => role !== 'civilian')
  .map(([seat]) => seat);
const nickMaps = nightOptions.filter((entry) => entry.payload.nickBySeat !== null);
const nickSample = nickMaps[0]?.payload.nickBySeat ?? null;

const checks = [
  ['6 игроков в комнате', started.players.length === 6],
  ['состав 2 мафии / шериф / доктор / 2 мирных',
    composition.mafia === 2 && composition.sheriff === 1 && composition.doctor === 1 && composition.civilian === 2],
  ['remote + host отклонены (К-24)', modeConflict !== null && modeConflict.includes('E_MODE_INVALID')],
  ['ночные действия пришли только акторам с никами',
    nightOptions.length > 0 && nickMaps.length === nightOptions.length &&
      actorRoles.every((role) => role !== 'civilian') &&
      namedRoles.every((seat) => actorSeats.includes(seat))],
  ['ник в подсказке совпадает с местом', nickSample !== null && nickSample['1'] === 'Игрок1'],
  ['голосование шло с телефонов', voteResults.length >= 1],
  ['победила город', finished.winner === 'city'],
  ['в финале роли всех шестерых', finished.roles.length === 6],
  ['чужих ролей в потоке нет (AC-02)', leaks.length === 0],
];

console.log(
  JSON.stringify(
    {
      code,
      winner: finished.winner,
      composition,
      rounds,
      modeConflict,
      actorSeats,
      actorRoles,
      nickSample: nickSample === null ? null : { 1: nickSample['1'], 2: nickSample['2'] },
      eliminated,
      voteResults: voteResults.map((result) => ({
        roundNo: result.roundNo,
        eliminatedSeat: result.eliminatedSeat,
        tie: result.tie,
        revote: result.revote,
      })),
      leaks,
    },
    null,
    2,
  ),
);

console.log('\n' + checks.map(([name, ok]) => `${ok ? 'OK  ' : 'FAIL'} ${name}`).join('\n'));

const failed = checks.filter(([, ok]) => !ok);
host.close();
for (const player of players) player.socket.close();
await server.close();
if (failed.length > 0) {
  throw new Error(`Провалено проверок: ${failed.map(([name]) => name).join(', ')}`);
}
process.exit(0);
