import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestServer } from './helpers';
import { createRoom, startTestServer, unwrap } from './helpers';
import type { TestClient } from './helpers';
import { closeClients, connectClient } from './helpers';

let server: TestServer;
let sockets: TestClient[] = [];

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  await server.close();
});

describe('HTTP', () => {
  it('отдаёт /health', async () => {
    const response = await fetch(`${server.url}/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { status: string; db: string; rooms: number };
    expect(body.status).toBe('ok');
    expect(body.db).toBe('ok');
    expect(body.rooms).toBe(0);
  });

  it('редиректит /r/:code на /play с кодом комнаты', async () => {
    const host = await connectClient(server.url);
    sockets.push(host);
    const created = await unwrap(createRoom(host));

    const response = await fetch(`${server.url}/r/${created.code}`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`/play?room=${created.code}`);
  });
});
