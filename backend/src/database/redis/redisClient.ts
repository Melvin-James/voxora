import { createClient } from 'redis';
import type { DependencyStatus } from '../../common/types/api.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';

function instantiateRedisClient(url: string) {
  return createClient({
    url,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries) => {
        if (retries > 10) {
          return new Error('Redis reconnect attempts exhausted');
        }
        return Math.min(retries * 200, 3000);
      },
    },
  });
}

export type VoxoraRedisClient = ReturnType<typeof instantiateRedisClient>;

export function createRedisClient(url: string, logger: AppLogger): VoxoraRedisClient {
  const client = instantiateRedisClient(url);

  client.on('error', (error: unknown) => {
    logger.error({ err: error }, 'Redis client error');
  });

  client.on('ready', () => {
    logger.info('Redis client ready');
  });

  return client;
}

export async function connectRedis(url: string, logger: AppLogger): Promise<VoxoraRedisClient> {
  const client = createRedisClient(url, logger);
  await client.connect();
  return client;
}

export async function disconnectRedis(
  client: VoxoraRedisClient | null,
  logger: AppLogger,
): Promise<void> {
  if (!client || !client.isOpen) {
    return;
  }
  await client.quit();
  logger.info('Redis connection closed');
}

export async function getRedisHealthStatus(
  client: VoxoraRedisClient | null,
  isConfigured: boolean,
): Promise<DependencyStatus> {
  if (!isConfigured) {
    return { status: 'not_configured', detail: 'REDIS_URL is not configured' };
  }

  if (!client || !client.isReady) {
    return { status: 'down', detail: 'Redis client is not ready' };
  }

  try {
    const reply = await client.ping();
    return reply === 'PONG'
      ? { status: 'up' }
      : { status: 'down', detail: `Unexpected Redis ping reply: ${reply}` };
  } catch (error) {
    return {
      status: 'down',
      detail: error instanceof Error ? error.message : 'Redis ping failed',
    };
  }
}
