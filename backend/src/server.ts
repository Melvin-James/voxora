import { realpathSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Queue, Worker } from 'bullmq';
import type { Express } from 'express';
import { createApp } from './app.js';
import { validateEnv, type AppEnv } from './config/env.js';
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
import { createLogger, type AppLogger } from './infrastructure/logger/logger.js';
import {
  closeBullMQQueues,
  closeBullMQWorkers,
  configureBullMQRedisFactory,
} from './infrastructure/queue/bullmq.js';
import {
  createSocketChatRealtimePublisher,
  createSocketPollRealtimePublisher,
  createSocketServer,
  emitChatTypingUpdate,
  evictUserFromRoomSockets,
  type ChatSocketPresenceTypingContract,
  type VoxoraSocketServer,
} from './infrastructure/socket/socketServer.js';
import { createAuthModule } from './modules/auth/auth.module.js';
import { createChatModule } from './modules/chat/chat.module.js';
import { createPollsModule } from './modules/polls/polls.module.js';
import { createRoomsModule } from './modules/rooms/rooms.module.js';
import {
  BullMQVoteReconciliationDispatcher,
  createVoteReconciliationQueue,
  createVoteReconciliationWorker,
} from './modules/votes/jobs/voteReconciliation.job.js';
import { createVotesModule } from './modules/votes/votes.module.js';

export interface ServerDependencies {
  validateEnv: typeof validateEnv;
  createLogger: typeof createLogger;
  connectMongoDB: typeof connectMongoDB;
  disconnectMongoDB: typeof disconnectMongoDB;
  getMongoHealthStatus: typeof getMongoHealthStatus;
  connectRedis: typeof connectRedis;
  disconnectRedis: typeof disconnectRedis;
  getRedisHealthStatus: typeof getRedisHealthStatus;
  configureBullMQRedisFactory: typeof configureBullMQRedisFactory;
  closeBullMQQueues: typeof closeBullMQQueues;
  closeBullMQWorkers: typeof closeBullMQWorkers;
  createVoteReconciliationQueue: typeof createVoteReconciliationQueue;
  createVoteReconciliationWorker: typeof createVoteReconciliationWorker;
  createAuthModule: typeof createAuthModule;
  createRoomsModule: typeof createRoomsModule;
  createPollsModule: typeof createPollsModule;
  createVotesModule: typeof createVotesModule;
  createChatModule: typeof createChatModule;
  createApp: typeof createApp;
  createSocketServer: typeof createSocketServer;
  createHttpServer: (app: Express) => HttpServer;
}

const defaultDependencies: ServerDependencies = {
  validateEnv,
  createLogger,
  connectMongoDB,
  disconnectMongoDB,
  getMongoHealthStatus,
  connectRedis,
  disconnectRedis,
  getRedisHealthStatus,
  configureBullMQRedisFactory,
  closeBullMQQueues,
  closeBullMQWorkers,
  createVoteReconciliationQueue,
  createVoteReconciliationWorker,
  createAuthModule,
  createRoomsModule,
  createPollsModule,
  createVotesModule,
  createChatModule,
  createApp,
  createSocketServer,
  createHttpServer: (app: Express) => createServer(app),
};

export interface StartServerOptions {
  rawEnv?: Record<string, string | undefined>;
  deps?: Partial<ServerDependencies>;
  registerSignalHandlers?: boolean;
  exitProcess?: (code: number) => void;
}

export interface StartedServer {
  env: AppEnv;
  logger: AppLogger;
  app: Express;
  httpServer: HttpServer;
  io: VoxoraSocketServer;
  shutdown: (signal?: NodeJS.Signals) => Promise<void>;
}

function closeSocketServer(io: VoxoraSocketServer): Promise<void> {
  return new Promise<void>((resolveClose) => {
    io.close(() => resolveClose());
  });
}

function closeHttpServer(httpServer: HttpServer): Promise<void> {
  if (!httpServer.listening) {
    return Promise.resolve();
  }

  return new Promise<void>((resolveClose, rejectClose) => {
    httpServer.close((err) => {
      if (err) {
        rejectClose(err);
        return;
      }
      resolveClose();
    });
  });
}

function listenHttpServer(httpServer: HttpServer, port: number, host: string): Promise<void> {
  return new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      httpServer.off('listening', onListening);
      rejectListen(err);
    };

    const onListening = () => {
      httpServer.off('error', onError);
      resolveListen();
    };

    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(port, host);
  });
}

async function cleanupPartialStartup(
  deps: ServerDependencies,
  redisClient: VoxoraRedisClient | null,
  mongoConnected: boolean,
  logger: AppLogger,
): Promise<void> {
  if (redisClient) {
    await deps.disconnectRedis(redisClient, logger).catch((cleanupError: unknown) => {
      logger.error({ err: cleanupError }, 'Failed to disconnect Redis during startup cleanup');
    });
  }

  if (mongoConnected) {
    await deps.disconnectMongoDB(logger).catch((cleanupError: unknown) => {
      logger.error({ err: cleanupError }, 'Failed to disconnect MongoDB during startup cleanup');
    });
  }
}

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const deps: ServerDependencies = { ...defaultDependencies, ...options.deps };
  const env = deps.validateEnv(options.rawEnv ?? process.env);
  const logger = deps.createLogger({
    appName: env.appName,
    level: env.logLevel,
  });

  let redisClient: VoxoraRedisClient | null = null;
  let mongoConnected = false;

  try {
    if (env.mongodbUri) {
      await deps.connectMongoDB(env.mongodbUri, logger);
      mongoConnected = true;
    } else {
      logger.warn('MONGODB_URI is not configured; starting without an active MongoDB connection');
    }

    if (env.redisUrl) {
      redisClient = await deps.connectRedis(env.redisUrl, logger);
      deps.configureBullMQRedisFactory(env.redisUrl, logger);
    } else {
      logger.warn('REDIS_URL is not configured; starting without an active Redis connection');
    }
  } catch (error) {
    logger.error({ err: error }, 'Startup dependency initialization failed');
    await cleanupPartialStartup(deps, redisClient, mongoConnected, logger);
    throw error;
  }

  let ioRef: VoxoraSocketServer | null = null;
  let chatPresenceTypingRef: ChatSocketPresenceTypingContract | null = null;
  const bullmqQueues: Queue[] = [];
  const bullmqWorkers: Worker[] = [];

  const authModule = deps.createAuthModule({
    env,
    logger,
    redisClient,
  });

  const roomsModule = deps.createRoomsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter: authModule.rateLimiter,
    onMemberLeftRoom: async (roomId, userId) => {
      if (ioRef) {
        await evictUserFromRoomSockets(ioRef, roomId, userId, chatPresenceTypingRef ?? undefined);
      }
    },
  });

  const shouldEnableBullMq =
    Boolean(env.redisUrl && redisClient) &&
    (env.nodeEnv !== 'test' || Boolean(options.deps?.createVoteReconciliationWorker));

  let reconciliationDispatcher: BullMQVoteReconciliationDispatcher | undefined;
  if (shouldEnableBullMq && env.redisUrl) {
    const queue = deps.createVoteReconciliationQueue(env.redisUrl, logger);
    bullmqQueues.push(queue);
    reconciliationDispatcher = new BullMQVoteReconciliationDispatcher(queue);
  }

  const realtimePublisher = createSocketPollRealtimePublisher(() => ioRef);

  const votesModule = deps.createVotesModule({
    env,
    logger,
    redisClient,
    tokenService: authModule.tokenService,
    rateLimiter: authModule.rateLimiter,
    roomMembershipReader: roomsModule.roomRepository,
    ...(reconciliationDispatcher ? { reconciliationDispatcher } : {}),
    realtimePublisher,
  });

  if (shouldEnableBullMq && env.redisUrl) {
    const worker = deps.createVoteReconciliationWorker({
      redisUrl: env.redisUrl,
      logger,
      processJob: async (jobData) => {
        await votesModule.voteService.reconcilePollResults(jobData);
      },
    });
    bullmqWorkers.push(worker);
  }

  const pollsModule = deps.createPollsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter: authModule.rateLimiter,
    roomMembershipReader: roomsModule.roomRepository,
    onPollPublished: (poll) => votesModule.voteService.handlePollPublished(poll),
    onPollClosed: (poll) => votesModule.voteService.handlePollClosed(poll),
  });

  const chatRealtimePublisher = createSocketChatRealtimePublisher(
    () => ioRef,
    () => chatPresenceTypingRef,
  );

  const chatModule = deps.createChatModule({
    env,
    logger,
    redisClient,
    tokenService: authModule.tokenService,
    rateLimiter: authModule.rateLimiter,
    roomMembershipReader: roomsModule.roomRepository,
    realtimePublisher: chatRealtimePublisher,
    onTypingChanged: async (roomId, typingUsers) => {
      if (ioRef) {
        await emitChatTypingUpdate(ioRef, roomId, typingUsers);
      }
    },
  });
  chatPresenceTypingRef = chatModule.presenceTypingService;

  const app = deps.createApp({
    env,
    logger,
    checkMongoHealth: () => deps.getMongoHealthStatus(Boolean(env.mongodbUri)),
    checkRedisHealth: () => deps.getRedisHealthStatus(redisClient, Boolean(env.redisUrl)),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
    pollsRouter: pollsModule.pollsRouter,
    votesRouter: votesModule.votesRouter,
    chatRouter: chatModule.chatRouter,
  });

  const httpServer = deps.createHttpServer(app);
  const io = deps.createSocketServer(httpServer, {
    corsOrigins: env.corsOrigins,
    logger,
    tokenService: authModule.tokenService,
    socketRateLimiter: authModule.socketRateLimiter,
    roomMembershipReader: roomsModule.roomRepository,
    chatHandlerDeps: {
      chatService: chatModule.chatService,
      presenceTypingService: chatModule.presenceTypingService,
      rateLimiter: authModule.rateLimiter,
      chatSendUserRule: env.rateLimit.chatSendUser,
      chatMutationUserRule: env.rateLimit.chatMutationUser,
    },
    requireOriginHeader: env.nodeEnv === 'production',
  });
  ioRef = io;

  try {
    await listenHttpServer(httpServer, env.port, env.host);
    logger.info(
      { host: env.host, port: env.port, env: env.nodeEnv },
      'Voxora backend server listening',
    );
  } catch (error) {
    logger.error({ err: error }, 'HTTP server failed to bind');
    await closeSocketServer(io).catch(() => undefined);
    await deps.closeBullMQWorkers(bullmqWorkers, logger).catch(() => undefined);
    await deps.closeBullMQQueues(bullmqQueues, logger).catch(() => undefined);
    await cleanupPartialStartup(deps, redisClient, mongoConnected, logger);
    throw error;
  }

  let shutdownPromise: Promise<void> | null = null;
  const exitProcess = options.exitProcess;
  let onSigInt: (() => void) | undefined;
  let onSigTerm: (() => void) | undefined;

  const removeSignalHandlers = () => {
    if (onSigInt) {
      process.off('SIGINT', onSigInt);
      onSigInt = undefined;
    }
    if (onSigTerm) {
      process.off('SIGTERM', onSigTerm);
      onSigTerm = undefined;
    }
  };

  const shutdown = (signal?: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    removeSignalHandlers();

    shutdownPromise = (async () => {
      logger.info({ signal }, 'Graceful shutdown initiated');

      const forceTimer = setTimeout(() => {
        logger.error('Graceful shutdown timed out; exiting process');
        exitProcess?.(1);
      }, env.shutdownTimeoutMs);
      forceTimer.unref();

      const teardownErrors: unknown[] = [];
      const runStep = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          teardownErrors.push(error);
        }
      };

      await runStep(() => closeSocketServer(io));
      await runStep(() => closeHttpServer(httpServer));
      chatModule.presenceTypingService.dispose();
      await runStep(() => deps.closeBullMQWorkers(bullmqWorkers, logger));
      await runStep(() => deps.closeBullMQQueues(bullmqQueues, logger));
      await runStep(() => deps.disconnectRedis(redisClient, logger));
      await runStep(() => deps.disconnectMongoDB(logger));

      clearTimeout(forceTimer);

      if (teardownErrors.length > 0) {
        logger.error(
          { err: teardownErrors[0], errorCount: teardownErrors.length },
          'Error during graceful shutdown',
        );
        exitProcess?.(1);
        throw teardownErrors[0];
      }

      logger.info('Graceful shutdown completed');
      exitProcess?.(0);
    })();

    return shutdownPromise;
  };

  if (options.registerSignalHandlers) {
    onSigInt = () => {
      void shutdown('SIGINT');
    };
    onSigTerm = () => {
      void shutdown('SIGTERM');
    };
    process.once('SIGINT', onSigInt);
    process.once('SIGTERM', onSigTerm);
  }

  return {
    env,
    logger,
    app,
    httpServer,
    io,
    shutdown,
  };
}

function isDirectEntrypoint(): boolean {
  if (!process.argv[1]) {
    return false;
  }

  const currentFile = fileURLToPath(import.meta.url);
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(currentFile);
  } catch {
    return resolve(process.argv[1]) === currentFile;
  }
}

if (isDirectEntrypoint()) {
  void startServer({
    registerSignalHandlers: true,
    exitProcess: (code) => process.exit(code),
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown bootstrap failure';
    process.stderr.write(`Failed to bootstrap Voxora backend: ${message}\n`);
    process.exit(1);
  });
}
