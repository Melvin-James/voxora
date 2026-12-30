import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  createSocketServer,
  type VoxoraSocketServer,
} from '../../src/infrastructure/socket/socketServer.js';

function parseEngineIoHandshake(rawPayload: string): { sid: string } {
  // Engine.IO v4 open packet starts with '0' followed by JSON
  const jsonText = rawPayload.startsWith('0') ? rawPayload.slice(1) : rawPayload;
  return JSON.parse(jsonText) as { sid: string };
}

describe('Socket.IO Initialization & Lifecycle Integration', () => {
  let httpServer: HttpServer | null = null;
  let io: VoxoraSocketServer | null = null;

  afterEach(async () => {
    if (io) {
      await new Promise<void>((resolve) => {
        io?.close(() => resolve());
      });
      io = null;
    }
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer?.close((err) => (err ? reject(err) : resolve()));
      });
    }
    httpServer = null;
  });

  it('completes Socket.IO handshake for allowed origin, sets socket.data.requestId, and disconnects cleanly on close', async () => {
    const logger = createLogger({ appName: 'voxora-socket-test', level: 'silent' });
    const infoSpy = vi.spyOn(logger, 'info');

    httpServer = createServer();
    io = createSocketServer(httpServer, {
      corsOrigins: ['https://app.voxora.test'],
      logger,
    });

    let connectedSocketId: string | undefined;
    let connectedRequestId: string | undefined;
    let disconnectReason: string | undefined;

    const connectedPromise = new Promise<void>((resolve) => {
      io?.on('connection', (socket) => {
        connectedSocketId = socket.id;
        connectedRequestId = socket.data.requestId;
        socket.on('disconnect', (reason) => {
          disconnectReason = reason;
        });
        resolve();
      });
    });

    await new Promise<void>((resolve) => {
      httpServer?.listen(0, '127.0.0.1', () => resolve());
    });

    const address = httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Engine.IO open handshake with allowed Origin
    const openRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: 'https://app.voxora.test' },
    });
    expect(openRes.status).toBe(200);
    expect(openRes.headers.get('access-control-allow-origin')).toBe('https://app.voxora.test');
    expect(openRes.headers.get('access-control-allow-credentials')).toBe('true');

    const { sid } = parseEngineIoHandshake(await openRes.text());
    expect(typeof sid).toBe('string');

    // 2. Socket.IO CONNECT packet ('40') on default namespace
    const connectRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`, {
      method: 'POST',
      headers: {
        Origin: 'https://app.voxora.test',
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: '40',
    });
    expect(connectRes.status).toBe(200);

    await connectedPromise;
    expect(connectedSocketId).toBeTruthy();
    expect(connectedRequestId).toBe(connectedSocketId);

    // 3. Disallowed origin must not receive CORS allow-origin header
    const blockedRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: 'https://untrusted.example.com' },
    });
    expect(blockedRes.headers.get('access-control-allow-origin')).toBeNull();

    // 4. Closing Socket.IO triggers socket disconnect and logs lifecycle events
    await new Promise<void>((resolve) => {
      io?.close(() => resolve());
    });
    io = null;

    expect(disconnectReason).toBe('server shutting down');
    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({ socketId: connectedSocketId }),
      'Socket client connected',
    );
    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({ socketId: connectedSocketId, reason: 'server shutting down' }),
      'Socket client disconnected',
    );
  });
});
