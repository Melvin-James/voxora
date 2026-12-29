import { createServer } from 'node:http';
import { createApp } from './app.js';
import { validateEnv } from './config/env.js';
import {
  connectMongoDB,
  disconnectMongoDB,
  getMongoHealthStatus,
} from './database/mongodb/mongooseClient.js';
import {
  connectRedis,
  disconnectRedis,
  getRedisHealthStatus,
  type VoxoraRedisClient,
} from './database/redis/redisClient.js';
import { createLogger } from './infrastructure/logger/logger.js';
import { closeBullMQQueues, configureBullMQRedisFactory } from './infrastructure/queue/bullmq.js';
import { createSocketServer } from './infrastructure/socket/socketServer.js';

async function bootstrap(): Promise<void> {
  const env = validateEnv(process.env);
  const logger = createLogger({
    appName: env.appName,
    level: env.logLevel,
  });

  let redisClient: VoxoraRedisClient | null = null;

  if (env.mongodbUri) {
    try {
      await connectMongoDB(env.mongodbUri, logger);
    } catch (error) {
      logger.error({ err: error }, 'Initial MongoDB connection failed');
      if (env.nodeEnv === 'production') {
        throw error;
      }
    }
  } else {
    logger.warn('MONGODB_URI is not configured; starting without an active MongoDB connection');
  }

  if (env.redisUrl) {
    try {
      redisClient = await connectRedis(env.redisUrl, logger);
      configureBullMQRedisFactory(env.redisUrl, logger);
    } catch (error) {
      logger.error({ err: error }, 'Initial Redis connection failed');
      if (env.nodeEnv === 'production') {
        throw error;
      }
    }
  } else {
    logger.warn('REDIS_URL is not configured; starting without an active Redis connection');
  }

  const app = createApp({
    env,
    logger,
    checkMongoHealth: () => getMongoHealthStatus(Boolean(env.mongodbUri)),
    checkRedisHealth: () => getRedisHealthStatus(redisClient, Boolean(env.redisUrl)),
  });

  const httpServer = createServer(app);
  const io = createSocketServer(httpServer, {
    corsOrigins: env.corsOrigins,
    logger,
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(env.port, env.host, () => {
      logger.info(
        { host: env.host, port: env.port, env: env.nodeEnv },
        'Voxora backend server listening',
      );
      resolve();
    });
  });

  let isShuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; exiting process');
      process.exit(1);
    }, env.shutdownTimeoutMs);
    forceTimer.unref();

    try {
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });

      await closeBullMQQueues([], logger);
      await disconnectRedis(redisClient, logger);
      await disconnectMongoDB(logger);

      clearTimeout(forceTimer);
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      clearTimeout(forceTimer);
      logger.error({ err: error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void bootstrap().catch((error) => {
  console.error('Failed to bootstrap Voxora backend:', error);
  process.exit(1);
});
