/**
 * Живой стенд с ботами: создаёт комнату на уже запущенном сервере, сажает
 * N ботов и держит их на связи, чтобы человек мог зайти в ту же комнату и
 * прогнать партию. Боты сами отвечают на ночные действия и голосуют
 * (`votingMode='app'`), но не трогают пульт ведущего: фазы переключает человек.
 *
 * Запуск: node packages/server/scripts/bots-live.mjs [baseUrl] [botCount] [nickPrefix]
 *   baseUrl    — адрес работающего сервера (по умолчанию http://127.0.0.1:3000)
 *   botCount   — число ботов (по умолчанию 7)
 *   nickPrefix — префикс ника (по умолчанию «Бот»; ники «Бот1»…)
 * Печатает ROOM/TOKEN/PLAYER URL; при ROOM_INFO_FILE пишет JSON с этими данными.
 */
import { writeFileSync } from 'node:fs';
import { io } from 'socket.io-client';

const base = (process.argv[2] ?? process.env.BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const botCount = Number(process.argv[3] ?? process.env.BOTS ?? 7);
const nickPrefix = process.argv[4] ?? process.env.NICK_PREFIX ?? 'Бот';
const infoFile = process.env.ROOM_INFO_FILE ?? null;

const pick = (items) => items[Math.floor(Math.random() * items.length)];
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...args) => console.log(stamp(), ...args);

const ack = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 8000);
    const callback = (result) => {
      clearTimeout(timer);
      if (!result || result.ok !== true) {
        reject(new Error(`${event}: ${JSON.stringify(result?.error ?? result)}`));
        return;
      }
      resolve(result.data);
    };
    if (payload === undefined) {
      socket.emit(event, callback);
    } else {
      socket.emit(event, payload, callback);
    }
  });

const connect = async () => {
  const socket = io(base, { transports: ['websocket'] });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
};

class Bot {
  constructor(socket, nick) {
    this.socket = socket;
    this.nick = nick;
    this.seat = null;
    this.role = null;
    this.phaseId = null;
    this.lastActionKey = null;
    this.sentVotes = new Set();
  }

  attach() {
    this.socket.on('phase:changed', (payload) => {
      this.phaseId = payload.phaseId;
    });
    this.socket.on('role:assigned', (payload) => {
      this.role = payload.role;
    });
    this.socket.on('action:options', (options) => {
      void this.act(options);
    });
    this.socket.on('vote:state', (state) => {
      void this.vote(state);
    });
  }

  async act(options) {
    if (options.selectedSeat !== null) {
      return;
    }
    const key = `${options.phaseId}:${options.phase}`;
    if (this.lastActionKey === key) {
      return;
    }
    this.lastActionKey = key;
    const disabled = new Set(options.disabledSeats ?? []);
    const available = options.seats.filter((seat) => !disabled.has(seat));
    if (available.length === 0) {
      return;
    }
    const targetSeat = pick(available);
    try {
      await ack(this.socket, 'action:submit', { targetSeat, phaseId: options.phaseId });
      log(`${this.nick} (№${this.seat}) ${options.phase} → №${targetSeat}`);
    } catch (error) {
      log(`${this.nick} (№${this.seat}) ${options.phase}: ${error.message}`);
    }
  }

  async vote(state) {
    if (state.closed || state.youVoted) {
      return;
    }
    const key = `${this.phaseId}:${state.roundNo}`;
    if (this.sentVotes.has(key)) {
      return;
    }
    this.sentVotes.add(key);
    const pool = (state.candidates ?? state.seats).filter((seat) => seat !== this.seat);
    const targetSeat = pool.length > 0 ? pick(pool) : null;
    try {
      await ack(this.socket, 'vote:cast', {
        roundNo: state.roundNo,
        targetSeat,
        abstain: targetSeat === null,
      });
      log(`${this.nick} (№${this.seat}) голос тур ${state.roundNo} → ${targetSeat ?? 'воздержание'}`);
    } catch (error) {
      if (!/E_ALREADY_VOTED|E_VOTE_CLOSED/.test(error.message)) {
        log(`${this.nick} (№${this.seat}) голос: ${error.message}`);
      }
    }
  }
}

const host = await connect();
const created = await ack(host, 'host:create');
const code = created.code;
log(`Комната ${code}, сервер ${base}`);

// Игроки рядом: локальный режим; голосование с телефонов — боты голосуют сами.
await ack(host, 'host:set_settings', { patch: { playMode: 'local', votingMode: 'app' } });

const bots = [];
for (let index = 1; index <= botCount; index += 1) {
  const socket = await connect();
  const bot = new Bot(socket, `${nickPrefix}${index}`);
  bot.attach();
  const joined = await ack(socket, 'room:join', { code, nick: bot.nick });
  bot.seat = joined.state.me?.seat ?? joined.state.players.find((p) => p.nick === bot.nick)?.seat ?? null;
  bot.token = joined.playerToken;
  bots.push(bot);
}
log(`Боты в комнате: ${bots.map((bot) => `${bot.seat}:${bot.nick}`).join(', ')}`);

const info = {
  base,
  code,
  hostToken: created.hostToken,
  hostUrl: `${base}/host`,
  playerUrl: `${base}/r/${code}`,
  bots: bots.map((bot) => ({ seat: bot.seat, nick: bot.nick, token: bot.token })),
};
if (infoFile) {
  writeFileSync(infoFile, JSON.stringify(info, null, 2), 'utf8');
}
console.log(`ROOM ${code}`);
console.log(`HOST ${created.hostToken}`);
console.log(`PLAYER ${info.playerUrl}`);

host.on('disconnect', () => log('ведущий отключён'));
host.on('game:finished', (payload) => log(`Партия завершена: ${payload.winner ?? payload.status}`));
host.on('vote:result', (payload) =>
  log(
    `Итог голоса тур ${payload.roundNo}: изгнан ${payload.eliminatedSeat ?? 'никто'}` +
      `${payload.revote ? ', переголосование' : ''}` +
      `${payload.doubleExileQueued ? ', дальше двойное изгнание' : ''}`,
  ),
);

process.on('SIGINT', () => {
  host.close();
  for (const bot of bots) {
    bot.socket.close();
  }
  process.exit(0);
});

// Живём, пока жив процесс.
await new Promise(() => undefined);
