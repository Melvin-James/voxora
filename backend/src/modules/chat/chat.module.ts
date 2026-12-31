import type { Router } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { VoxoraRedisClient } from '../../database/redis/redisClient.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';
import type { RateLimiter } from '../../infrastructure/rateLimit/rateLimit.types.js';
import type { TokenService } from '../auth/services/token.service.js';
import type { RoomMembershipReader } from '../rooms/rooms.types.js';
import type {
  ChatEphemeralStateStore,
  ChatMessageRepository,
  ChatRealtimePublisher,
  RoomTypingUser,
} from './chat.types.js';
import { MongooseChatRepository } from './repositories/mongooseChat.repository.js';
import { createChatRouter } from './routes/chat.routes.js';
import { ChatService } from './services/chat.service.js';
import { ChatPresenceTypingService } from './services/chatPresenceTyping.service.js';
import { InMemoryChatEphemeralStateStore } from './stores/inMemoryChatEphemeral.store.js';
import { RedisChatEphemeralStateStore } from './stores/redisChatEphemeral.store.js';

export interface CreateChatModuleOptions {
  env: AppEnv;
  logger: AppLogger;
  redisClient: VoxoraRedisClient | null;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
  roomMembershipReader: RoomMembershipReader;
  chatRepository?: ChatMessageRepository;
  chatEphemeralStateStore?: ChatEphemeralStateStore;
  realtimePublisher?: ChatRealtimePublisher;
  onTypingChanged?: (roomId: string, typingUsers: RoomTypingUser[]) => Promise<void> | void;
  nowFn?: () => Date;
  typingExpiryDelayMs?: number;
}

export interface ChatModule {
  chatRouter: Router;
  chatService: ChatService;
  chatRepository: ChatMessageRepository;
  chatEphemeralStateStore: ChatEphemeralStateStore;
  presenceTypingService: ChatPresenceTypingService;
}

export function createChatModule(options: CreateChatModuleOptions): ChatModule {
  const chatRepository = options.chatRepository ?? new MongooseChatRepository();
  const shouldUseRedisStore = options.env.nodeEnv === 'production' || Boolean(options.env.redisUrl);
  const chatEphemeralStateStore =
    options.chatEphemeralStateStore ??
    (shouldUseRedisStore || options.redisClient
      ? new RedisChatEphemeralStateStore(options.redisClient)
      : new InMemoryChatEphemeralStateStore());

  const presenceTypingService = new ChatPresenceTypingService({
    store: chatEphemeralStateStore,
    logger: options.logger,
    ...(options.onTypingChanged ? { onTypingChanged: options.onTypingChanged } : {}),
    ...(options.typingExpiryDelayMs !== undefined
      ? { typingExpiryDelayMs: options.typingExpiryDelayMs }
      : {}),
  });

  const chatService = new ChatService({
    chatRepository,
    roomMembershipReader: options.roomMembershipReader,
    logger: options.logger,
    ...(options.realtimePublisher ? { realtimePublisher: options.realtimePublisher } : {}),
    ...(options.nowFn ? { nowFn: options.nowFn } : {}),
  });

  const chatRouter = createChatRouter({
    env: options.env,
    chatService,
    tokenService: options.tokenService,
    rateLimiter: options.rateLimiter,
  });

  return {
    chatRouter,
    chatService,
    chatRepository,
    chatEphemeralStateStore,
    presenceTypingService,
  };
}
