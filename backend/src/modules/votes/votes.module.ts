import type { Router } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { VoxoraRedisClient } from '../../database/redis/redisClient.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';
import type { RateLimiter } from '../../infrastructure/rateLimit/rateLimit.types.js';
import type { TokenService } from '../auth/services/token.service.js';
import type { RoomMembershipReader } from '../rooms/rooms.types.js';
import { MongooseVoteRepository } from './repositories/mongooseVote.repository.js';
import { createVotesRouter } from './routes/vote.routes.js';
import { VoteService } from './services/vote.service.js';
import { InMemoryVoteResultsStore } from './stores/inMemoryVoteResults.store.js';
import { RedisVoteResultsStore } from './stores/redisVoteResults.store.js';
import type {
  PollRealtimePublisher,
  VoteReconciliationDispatcher,
  VoteRepository,
  VoteResultsStore,
} from './votes.types.js';

export interface CreateVotesModuleOptions {
  env: AppEnv;
  logger: AppLogger;
  redisClient: VoxoraRedisClient | null;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
  roomMembershipReader: RoomMembershipReader;
  voteRepository?: VoteRepository;
  voteResultsStore?: VoteResultsStore;
  reconciliationDispatcher?: VoteReconciliationDispatcher;
  realtimePublisher?: PollRealtimePublisher;
  nowFn?: () => Date;
}

export interface VotesModule {
  votesRouter: Router;
  voteService: VoteService;
  voteRepository: VoteRepository;
  voteResultsStore: VoteResultsStore;
}

export function createVotesModule(options: CreateVotesModuleOptions): VotesModule {
  const voteRepository = options.voteRepository ?? new MongooseVoteRepository();
  const shouldUseRedisStore = options.env.nodeEnv === 'production' || Boolean(options.env.redisUrl);
  const voteResultsStore =
    options.voteResultsStore ??
    (shouldUseRedisStore || options.redisClient
      ? new RedisVoteResultsStore(options.redisClient)
      : new InMemoryVoteResultsStore());

  const voteService = new VoteService({
    voteRepository,
    voteResultsStore,
    roomMembershipReader: options.roomMembershipReader,
    logger: options.logger,
    ...(options.reconciliationDispatcher
      ? { reconciliationDispatcher: options.reconciliationDispatcher }
      : {}),
    ...(options.realtimePublisher ? { realtimePublisher: options.realtimePublisher } : {}),
    ...(options.nowFn ? { nowFn: options.nowFn } : {}),
  });

  const votesRouter = createVotesRouter({
    env: options.env,
    voteService,
    tokenService: options.tokenService,
    rateLimiter: options.rateLimiter,
  });

  return {
    votesRouter,
    voteService,
    voteRepository,
    voteResultsStore,
  };
}
