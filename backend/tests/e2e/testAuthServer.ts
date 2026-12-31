import { createServer } from 'node:http';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import {
  createSocketChatRealtimePublisher,
  createSocketPollRealtimePublisher,
  createSocketServer,
  emitChatTypingUpdate,
  evictUserFromRoomSockets,
  type ChatSocketPresenceTypingContract,
  type VoxoraSocketServer,
} from '../../src/infrastructure/socket/socketServer.js';
import { createAuthModule } from '../../src/modules/auth/auth.module.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { InMemoryOtpStore } from '../../src/modules/auth/services/inMemoryOtpStore.js';
import { InMemoryPasswordResetGrantStore } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createChatModule } from '../../src/modules/chat/chat.module.js';
import { InMemoryChatRepository } from '../../src/modules/chat/repositories/inMemoryChat.repository.js';
import { InMemoryChatEphemeralStateStore } from '../../src/modules/chat/stores/inMemoryChatEphemeral.store.js';
import { createPollsModule } from '../../src/modules/polls/polls.module.js';
import { InMemoryPollRepository } from '../../src/modules/polls/repositories/inMemoryPoll.repository.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { InMemoryVoteRepository } from '../../src/modules/votes/repositories/inMemoryVote.repository.js';
import { InMemoryVoteResultsStore } from '../../src/modules/votes/stores/inMemoryVoteResults.store.js';
import { createVotesModule } from '../../src/modules/votes/votes.module.js';

/**
 * Isolated test-only server harness for Playwright E2E tests.
 * Uses in-memory repositories and MockEmailProvider so E2E tests verify
 * real HTTP cookies, CSRF, JWTs, and Socket.IO without production credentials.
 */
async function main() {
  let timeOffsetMs = 0;
  const nowFn = () => new Date(Date.now() + timeOffsetMs);

  const env = validateEnv({
    NODE_ENV: 'test',
    APP_NAME: 'voxora-e2e-backend',
    HOST: '127.0.0.1',
    PORT: process.env.E2E_BACKEND_PORT || '4000',
    LOG_LEVEL: 'silent',
    CORS_ORIGIN: 'http://localhost:4173,http://127.0.0.1:4173,http://localhost:5173',
  });

  const logger = createLogger({ appName: env.appName, level: env.logLevel });
  const userRepository = new InMemoryUserRepository();
  const otpStore = new InMemoryOtpStore({ nowFn: () => Date.now() + timeOffsetMs });
  const passwordResetGrantStore = new InMemoryPasswordResetGrantStore({
    nowFn: () => Date.now() + timeOffsetMs,
  });
  const refreshSessionRepository = new InMemoryRefreshSessionRepository();
  const tokenRevocationStore = new InMemoryTokenRevocationStore();
  const emailProvider = new MockEmailProvider();
  const rateLimiter = new InMemoryRateLimiter({ nowFn: () => Date.now() + timeOffsetMs });
  const roomRepository = new InMemoryRoomRepository({
    resolveOwnerDisplayName: async (ownerId) =>
      (await userRepository.findById(ownerId))?.displayName ?? null,
  });
  const pollRepository = new InMemoryPollRepository();
  const voteRepository = new InMemoryVoteRepository(pollRepository);
  const voteResultsStore = new InMemoryVoteResultsStore({
    nowMsFn: () => Date.now() + timeOffsetMs,
  });
  const chatRepository = new InMemoryChatRepository();
  const chatEphemeralStateStore = new InMemoryChatEphemeralStateStore(
    () => Date.now() + timeOffsetMs,
  );
  let ioRef: VoxoraSocketServer | null = null;
  let chatPresenceTypingRef: ChatSocketPresenceTypingContract | null = null;
  const realtimePublisher = createSocketPollRealtimePublisher(() => ioRef);
  const chatRealtimePublisher = createSocketChatRealtimePublisher(
    () => ioRef,
    () => chatPresenceTypingRef,
  );

  const authModule = createAuthModule({
    env,
    logger,
    redisClient: null,
    userRepository,
    otpStore,
    passwordResetGrantStore,
    refreshSessionRepository,
    tokenRevocationStore,
    rateLimiter,
    emailProvider,
    nowFn,
  });

  const roomsModule = createRoomsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomRepository,
    nowFn,
    onMemberLeftRoom: async (roomId, userId) => {
      if (ioRef) {
        await evictUserFromRoomSockets(ioRef, roomId, userId, chatPresenceTypingRef ?? undefined);
      }
    },
  });

  const votesModule = createVotesModule({
    env,
    logger,
    redisClient: null,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    voteRepository,
    voteResultsStore,
    realtimePublisher,
    nowFn,
  });

  const pollsModule = createPollsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    pollRepository,
    nowFn,
    onPollPublished: (poll) => votesModule.voteService.handlePollPublished(poll),
    onPollClosed: (poll) => votesModule.voteService.handlePollClosed(poll),
  });

  const chatModule = createChatModule({
    env,
    logger,
    redisClient: null,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    chatRepository,
    chatEphemeralStateStore,
    realtimePublisher: chatRealtimePublisher,
    onTypingChanged: async (roomId, typingUsers) => {
      if (ioRef) {
        await emitChatTypingUpdate(ioRef, roomId, typingUsers);
      }
    },
    nowFn,
  });
  chatPresenceTypingRef = chatModule.presenceTypingService;

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
    pollsRouter: pollsModule.pollsRouter,
    votesRouter: votesModule.votesRouter,
    chatRouter: chatModule.chatRouter,
    configureExtraRoutes: (expressApp) => {
      expressApp.get('/__test/health', (_req, res) => {
        res.status(200).json({ ok: true });
      });

      expressApp.post('/__test/reset', (_req, res) => {
        userRepository.clear();
        otpStore.clear();
        passwordResetGrantStore.clear();
        refreshSessionRepository.clear();
        tokenRevocationStore.clear();
        emailProvider.clear();
        rateLimiter.clear();
        roomRepository.clear();
        pollRepository.clear();
        voteRepository.clear();
        voteResultsStore.clear();
        chatRepository.clear();
        chatEphemeralStateStore.clear();
        chatModule.presenceTypingService.dispose();
        timeOffsetMs = 0;
        res.status(200).json({ reset: true });
      });

      expressApp.get('/__test/latest-otp', (req, res) => {
        const email = typeof req.query.email === 'string' ? req.query.email : '';
        const latest = emailProvider.getLatestForEmail(email);
        if (!latest) {
          res.status(404).json({ error: 'No OTP captured for email' });
          return;
        }
        res.status(200).json({ otp: latest.otp });
      });

      expressApp.post('/__test/advance-time', (req, res) => {
        const seconds = Number((req.body as { seconds?: unknown })?.seconds ?? 0);
        if (Number.isFinite(seconds) && seconds > 0) {
          timeOffsetMs += seconds * 1000;
        }
        res.status(200).json({ timeOffsetMs });
      });
    },
  });

  const httpServer = createServer(app);
  const io = createSocketServer(httpServer, {
    corsOrigins: env.corsOrigins,
    logger,
    tokenService: authModule.tokenService,
    socketRateLimiter: authModule.socketRateLimiter,
    roomMembershipReader: roomRepository,
    chatHandlerDeps: {
      chatService: chatModule.chatService,
      presenceTypingService: chatModule.presenceTypingService,
      rateLimiter,
      chatSendUserRule: env.rateLimit.chatSendUser,
      chatMutationUserRule: env.rateLimit.chatMutationUser,
    },
  });
  ioRef = io;

  await new Promise<void>((resolve) => {
    httpServer.listen(env.port, () => resolve());
  });

  const shutdown = () => {
    io.close(() => {
      httpServer.close(() => process.exit(0));
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

void main();
