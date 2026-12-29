import { Queue, RedisConnection, createNodeRedisClient, type QueueOptions } from 'bullmq';
import { createClient } from 'redis';
import type { AppLogger } from '../logger/logger.js';

let configuredRedisUrl: string | null = null;

/**
 * Registers BullMQ's global pluggable client factory using node-redis.
 * Must be invoked before creating BullMQ Queue or Worker instances.
 */
export function configureBullMQRedisFactory(redisUrl: string, logger: AppLogger): void {
  if (configuredRedisUrl === redisUrl) {
    return;
  }

  configuredRedisUrl = redisUrl;
  RedisConnection.clientFactory = () => {
    const client = createClient({ url: redisUrl });
    client.on('error', (error: unknown) => {
      logger.error({ err: error }, 'BullMQ node-redis client error');
    });
    return createNodeRedisClient(client);
  };
}

export function createBullMQQueue(
  name: string,
  redisUrl: string,
  logger: AppLogger,
  options?: Omit<QueueOptions, 'connection'>,
): Queue {
  configureBullMQRedisFactory(redisUrl, logger);

  return new Queue(name, {
    ...options,
    connection: {},
  });
}

export async function closeBullMQQueues(queues: Queue[], logger: AppLogger): Promise<void> {
  if (queues.length === 0) {
    return;
  }

  await Promise.all(queues.map((queue) => queue.close()));
  logger.info({ queueCount: queues.length }, 'BullMQ queues closed');
}
