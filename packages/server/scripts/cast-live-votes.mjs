/** Голосует оставшимися игроками живого стенда шага 6. */
import { io } from 'socket.io-client';

const base = 'http://127.0.0.1:3122';
const roundNo = Number(process.argv[2] ?? 1);
const ballots = JSON.parse(process.argv[3] ?? '[]');

const ack = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 7000);
    socket.emit(event, payload, (result) => {
      clearTimeout(timer);
      if (!result || result.ok !== true) {
        reject(new Error(`${event}: ${JSON.stringify(result)}`));
        return;
      }
      resolve(result.data);
    });
  });

const results = [];
for (const ballot of ballots) {
  const socket = io(base, { transports: ['websocket'], auth: { token: ballot.token } });
  await new Promise((resolve) => socket.once('connect', resolve));
  const result = await ack(socket, 'vote:cast', {
    roundNo,
    targetSeat: ballot.targetSeat,
    abstain: ballot.abstain === true,
  });
  results.push({ seat: ballot.seat, result });
  socket.close();
}
console.log(JSON.stringify(results, null, 2));
