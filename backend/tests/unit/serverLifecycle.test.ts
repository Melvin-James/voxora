import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { VoxoraRedisClient } from '../../src/database/redis/redisClient.js';
import { startServer, type ServerDependencies } from '../../src/server.js';

async function getFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(address.port);
      });
    });
  });
}

function createBaseRawEnv(
  port: number,
  nodeEnv: 'development' | 'test' | 'production' = 'development',
) {
  return {
    NODE_ENV: nodeEnv,
    APP_NAME: 'voxora-lifecycle-test',
    HOST: '127.0.0.1',
    PORT: String(port),
    LOG_LEVEL: 'silent',
    SHUTDOWN_TIMEOUT_MS: '2000',
    CORS_ORIGIN: 'http://localhost:5173',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/voxora_test',
    REDIS_URL: 'redis://127.0.0.1:6379',
    JWT_ACCESS_SECRET: 'lifecycle-test-jwt-secret-at-least-32-chars',
    REFRESH_TOKEN_HMAC_SECRET: 'lifecycle-test-refresh-secret-at-least-32-ch',
    OTP_HMAC_SECRET: 'lifecycle-test-otp-secret-at-least-32-chars',
    CSRF_HMAC_SECRET: 'lifecycle-test-csrf-secret-at-least-32-chars',
    SMTP_HOST: 'smtp-relay.brevo.com',
    SMTP_PORT: '587',
    SMTP_USER: 'test-smtp-user',
    SMTP_PASS: 'test-smtp-pass',
    EMAIL_FROM_NAME: 'Voxora',
    EMAIL_FROM_ADDRESS: 'anti26886@gmail.com',
  };
}

describe('Server startup and graceful shutdown lifecycle', () => {
  it('fails startup clearly when MongoDB connection fails in development instead of swallowing the error', async () => {
    const port = await getFreePort();
    const connectMongoDB = vi.fn().mockRejectedValue(new Error('Atlas connection refused'));
    const connectRedis = vi.fn();

    await expect(
      startServer({
        rawEnv: createBaseRawEnv(port, 'development'),
        deps: {
          connectMongoDB,
          connectRedis,
        } as Partial<ServerDependencies>,
      }),
    ).rejects.toThrow('Atlas connection refused');

    expect(connectMongoDB).toHaveBeenCalledTimes(1);
    expect(connectRedis).not.toHaveBeenCalled();
  });

  it('disconnects MongoDB if Redis connection fails later during startup', async () => {
    const port = await getFreePort();
    const connectMongoDB = vi.fn().mockResolvedValue({} as never);
    const disconnectMongoDB = vi.fn().mockResolvedValue(undefined);
    const connectRedis = vi.fn().mockRejectedValue(new Error('Redis handshake failed'));

    await expect(
      startServer({
        rawEnv: createBaseRawEnv(port, 'development'),
        deps: {
          connectMongoDB,
          disconnectMongoDB,
          connectRedis,
        } as Partial<ServerDependencies>,
      }),
    ).rejects.toThrow('Redis handshake failed');

    expect(disconnectMongoDB).toHaveBeenCalledTimes(1);
  });

  it('stops Socket.IO, HTTP server, queues, Redis, and MongoDB cleanly and prevents duplicate shutdown', async () => {
    const port = await getFreePort();
    const events: string[] = [];
    const fakeRedisClient = { isOpen: true, isReady: true } as unknown as VoxoraRedisClient;
    const exitProcess = vi.fn();

    const connectMongoDB = vi.fn(async () => {
      events.push('connectMongoDB');
      return {} as never;
    });
    const connectRedis = vi.fn(async () => {
      events.push('connectRedis');
      return fakeRedisClient;
    });
    const configureBullMQRedisFactory = vi.fn();
    const closeBullMQQueues = vi.fn(async () => {
      events.push('closeBullMQQueues');
    });
    const disconnectRedis = vi.fn(async () => {
      events.push('disconnectRedis');
    });
    const disconnectMongoDB = vi.fn(async () => {
      events.push('disconnectMongoDB');
    });

    const started = await startServer({
      rawEnv: createBaseRawEnv(port, 'test'),
      exitProcess,
      deps: {
        connectMongoDB,
        connectRedis,
        configureBullMQRedisFactory,
        closeBullMQQueues,
        disconnectRedis,
        disconnectMongoDB,
      },
    });

    await Promise.all([started.shutdown('SIGTERM'), started.shutdown('SIGINT')]);

    expect(events).toEqual([
      'connectMongoDB',
      'connectRedis',
      'closeBullMQQueues',
      'disconnectRedis',
      'disconnectMongoDB',
    ]);
    expect(closeBullMQQueues).toHaveBeenCalledTimes(1);
    expect(disconnectRedis).toHaveBeenCalledTimes(1);
    expect(disconnectMongoDB).toHaveBeenCalledTimes(1);
    expect(exitProcess).toHaveBeenCalledWith(0);
    expect(started.httpServer.listening).toBe(false);
  });

  it('still attempts MongoDB disconnection when Redis teardown throws during shutdown', async () => {
    const port = await getFreePort();
    const fakeRedisClient = { isOpen: true, isReady: true } as unknown as VoxoraRedisClient;
    const exitProcess = vi.fn();
    const disconnectMongoDB = vi.fn().mockResolvedValue(undefined);

    const started = await startServer({
      rawEnv: createBaseRawEnv(port, 'test'),
      exitProcess,
      deps: {
        connectMongoDB: vi.fn().mockResolvedValue({} as never),
        connectRedis: vi.fn().mockResolvedValue(fakeRedisClient),
        configureBullMQRedisFactory: vi.fn(),
        closeBullMQQueues: vi.fn().mockResolvedValue(undefined),
        disconnectRedis: vi.fn().mockRejectedValue(new Error('Redis quit failed')),
        disconnectMongoDB,
      },
    });

    await expect(started.shutdown('SIGTERM')).rejects.toThrow('Redis quit failed');
    expect(disconnectMongoDB).toHaveBeenCalledTimes(1);
    expect(exitProcess).toHaveBeenCalledWith(1);
  });
});
