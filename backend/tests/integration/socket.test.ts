import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as createIoClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import { SocketRateLimiter } from '../../src/infrastructure/rateLimit/socketRateLimiter.js';
import {
  createSocketServer,
  type VoxoraSocketServer,
} from '../../src/infrastructure/socket/socketServer.js';
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

function connectClient(
  url: string,
  options: { token?: string; origin?: string },
): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = createIoClient(url, {
      autoConnect: false,
      transports: ['websocket', 'polling'],
      auth: options.token ? { token: options.token } : {},
      extraHeaders: options.origin ? { Origin: options.origin } : undefined,
      reconnection: false,
    });

    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.close();
      reject(err);
    });
    client.connect();
  });
}

describe('Socket.IO Authentication, Origin & Rate-Limiting Integration', () => {
  let httpServer: HttpServer | null = null;
  let io: VoxoraSocketServer | null = null;
  const openClients: ClientSocket[] = [];

  afterEach(async () => {
    for (const client of openClients.splice(0)) {
      client.close();
    }
    if (io) {
      await new Promise<void>((resolve) => io?.close(() => resolve()));
      io = null;
    }
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) =>
        httpServer?.close((err) => (err ? reject(err) : resolve())),
      );
    }
    httpServer = null;
  });

  async function setupSocketHarness(options?: {
    handshakeMax?: number;
    userEventMax?: number;
    connectionEventMax?: number;
  }) {
    const env = createTestEnv({ corsOrigins: ['https://app.voxora.test'] });
    const logger = createLogger({ appName: 'voxora-socket-test', level: 'silent' });
    const revocationStore = new InMemoryTokenRevocationStore();
    const tokenService = new TokenService(env.auth, revocationStore);
    const rateLimiter = new InMemoryRateLimiter();
    const socketRateLimiter = new SocketRateLimiter(rateLimiter, {
      handshakeIp: { max: options?.handshakeMax ?? 20, windowSeconds: 60 },
      userEvent: { max: options?.userEventMax ?? 60, windowSeconds: 10 },
      connectionEvent: { max: options?.connectionEventMax ?? 30, windowSeconds: 10 },
    });

    httpServer = createServer();
    io = createSocketServer(httpServer, {
      corsOrigins: env.corsOrigins,
      logger,
      tokenService,
      socketRateLimiter,
    });

    await new Promise<void>((resolve) => httpServer?.listen(0, '127.0.0.1', () => resolve()));
    const address = httpServer.address() as AddressInfo;

    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      tokenService,
      revocationStore,
      logger,
    };
  }

  it('authenticates handshake via Bearer JWT, populates socket.data.user, and rejects missing/invalid/revoked/untrusted clients', async () => {
    const { baseUrl, tokenService, revocationStore, logger } = await setupSocketHarness();
    const infoSpy = vi.spyOn(logger, 'info');

    let serverUserId: string | undefined;
    let serverRequestId: string | undefined;
    io?.on('connection', (socket) => {
      serverUserId = socket.data.user.userId;
      serverRequestId = socket.data.requestId;
    });

    // Missing token rejected
    await expect(connectClient(baseUrl, { origin: 'https://app.voxora.test' })).rejects.toThrow(
      ERROR_CODES.UNAUTHORIZED,
    );

    // Invalid token rejected
    await expect(
      connectClient(baseUrl, { token: 'invalid.jwt.token', origin: 'https://app.voxora.test' }),
    ).rejects.toThrow(ERROR_CODES.TOKEN_INVALID);

    // Untrusted origin rejected
    const validToken = await tokenService.signAccessToken({
      userId: 'user-socket-1',
      email: 'socket@example.com',
      displayName: 'Socket User',
    });
    await expect(
      connectClient(baseUrl, { token: validToken, origin: 'https://evil.example.com' }),
    ).rejects.toThrow();

    // Valid token + trusted origin connects cleanly
    const client = await connectClient(baseUrl, {
      token: validToken,
      origin: 'https://app.voxora.test',
    });
    openClients.push(client);
    expect(client.connected).toBe(true);
    expect(serverUserId).toBe('user-socket-1');
    expect(serverRequestId).toBe(client.id);
    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-socket-1', socketId: client.id }),
      'Authenticated socket client connected',
    );

    // Revoked token rejected on subsequent connection
    const claims = await tokenService.verifyAccessToken(validToken);
    await revocationStore.revokeJti(claims.jti, 60);
    await expect(
      connectClient(baseUrl, { token: validToken, origin: 'https://app.voxora.test' }),
    ).rejects.toThrow(ERROR_CODES.TOKEN_REVOKED);
  });

  it('enforces per-socket, per-user (across sockets), and handshake rate limits', async () => {
    const { baseUrl, tokenService } = await setupSocketHarness({
      handshakeMax: 5,
      userEventMax: 3,
      connectionEventMax: 2,
    });

    const token = await tokenService.signAccessToken({
      userId: 'rate-user-1',
      email: 'rate@example.com',
      displayName: 'Rate User',
    });

    const client1 = await connectClient(baseUrl, {
      token,
      origin: 'https://app.voxora.test',
    });
    const client2 = await connectClient(baseUrl, {
      token,
      origin: 'https://app.voxora.test',
    });
    openClients.push(client1, client2);

    const errorsOnClient1: Array<{ code: string }> = [];
    const errorsOnClient2: Array<{ code: string }> = [];
    client1.on('system:error', (payload) => errorsOnClient1.push(payload));
    client2.on('system:error', (payload) => errorsOnClient2.push(payload));

    // Per-socket limit is 2 -> 3rd event on client1 hits connection limit
    client1.emit('ping:one');
    client1.emit('ping:two');
    client1.emit('ping:three');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(errorsOnClient1.some((e) => e.code === ERROR_CODES.RATE_LIMIT_EXCEEDED)).toBe(true);

    // Per-user limit is 3 (client1 already used 3 user increments or 2+1) -> client2 hits user limit
    client2.emit('ping:four');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(errorsOnClient2.some((e) => e.code === ERROR_CODES.RATE_LIMIT_EXCEEDED)).toBe(true);

    // Handshake limit is 5 (2 already used) -> 4th more handshake fails with RATE_LIMIT_EXCEEDED
    for (let i = 0; i < 3; i += 1) {
      const extra = await connectClient(baseUrl, { token, origin: 'https://app.voxora.test' });
      openClients.push(extra);
    }
    await expect(
      connectClient(baseUrl, { token, origin: 'https://app.voxora.test' }),
    ).rejects.toThrow(ERROR_CODES.RATE_LIMIT_EXCEEDED);
  });
});
