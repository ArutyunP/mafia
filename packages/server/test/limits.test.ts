import { afterEach, describe, it } from 'vitest';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  connectClient,
  createRoom,
  expectError,
  joinRoom,
  startTestServer,
  testLimits,
  unwrap,
} from './helpers';

const servers: TestServer[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  closeClients(clients);
  clients.length = 0;
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

describe('лимиты', () => {
  it('отклоняет 6-е создание комнаты за минуту с одного IP', async () => {
    const server = await startTestServerWithLimits({ roomCreatePerMinute: 5, roomsPerIp: 100 });
    const host = await client(server);

    for (let index = 1; index <= 5; index += 1) {
      await unwrap(createRoom(host));
    }
    await expectError(createRoom(host), 'E_RATE_LIMIT');
  });

  it('ограничивает число активных комнат на IP', async () => {
    const server = await startTestServerWithLimits({ roomCreatePerMinute: 100, roomsPerIp: 2 });
    const host = await client(server);

    await unwrap(createRoom(host));
    await unwrap(createRoom(host));
    await expectError(createRoom(host), 'E_RATE_LIMIT');
  });

  it('блокирует IP после 20 ошибок входа', async () => {
    const server = await startTestServerWithLimits({
      joinErrorsBeforeBlock: 20,
      joinBlockMs: 60_000,
      joinPerIpPerMinute: 1000,
      joinPerSocketPerMinute: 1000,
    });
    const guest = await client(server);

    for (let index = 1; index <= 20; index += 1) {
      await expectError(joinRoom(guest, 'ZZZZZZ', 'Гость'), 'E_BAD_CODE');
    }
    await expectError(joinRoom(guest, 'ZZZZZZ', 'Гость'), 'E_RATE_LIMIT');
  });
});

async function client(server: TestServer): Promise<TestClient> {
  const socket = await connectClient(server.url);
  clients.push(socket);
  return socket;
}

async function startTestServerWithLimits(
  overrides: Parameters<typeof testLimits>[0],
): Promise<TestServer> {
  const server = await startTestServer({ limits: testLimits(overrides) });
  servers.push(server);
  return server;
}
