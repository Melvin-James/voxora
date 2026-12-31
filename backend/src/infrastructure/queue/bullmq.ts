import {
  Queue,
  RedisConnection,
  Worker,
  createNodeRedisClient,
  type Processor,
  type QueueOptions,
  type WorkerOptions,
} from 'bullmq';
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

export function createBullMQQueue<TData = unknown>(
  name: string,
  redisUrl: string,
  logger: AppLogger,
  options?: Omit<QueueOptions, 'connection'>,
): Queue<TData> {
  configureBullMQRedisFactory(redisUrl, logger);

  return new Queue<TData>(name, {
    ...options,
    connection: {},
  });
}

export function createBullMQWorker<TData = unknown, TResult = void>(
  name: string,
  redisUrl: string,
  processor: Processor<TData, TResult>,
  logger: AppLogger,
  options?: Omit<WorkerOptions, 'connection'>,
): Worker<TData, TResult> {
  configureBullMQRedisFactory(redisUrl, logger);

  const worker = new Worker<TData, TResult>(name, processor, {
    ...options,
    connection: {},
  });

  worker.on('error', (error) => {
    logger.error({ queue: name, err: error }, 'BullMQ worker error');
  });

  worker.on('failed', (job, error) => {
    logger.warn(
      {
        queue: name,
        jobId: job?.id,
        attemptsMade: job?.attemptsMade,
        err: error,
      },
      'BullMQ job attempt failed',
    );
  });

  return worker;
}

export async function closeBullMQWorkers(workers: Worker[], logger: AppLogger): Promise<void> {
  if (workers.length === 0) {
    return;
  }

  await Promise.all(workers.map((worker) => worker.close()));
  logger.info({ workerCount: workers.length }, 'BullMQ workers closed');
}

export async function closeBullMQQueues(queues: Queue[], logger: AppLogger): Promise<void> {
  if (queues.length === 0) {
    return;
  }

  await Promise.all(queues.map((queue) => queue.close()));
  logger.info({ queueCount: queues.length }, 'BullMQ queues closed');
}
