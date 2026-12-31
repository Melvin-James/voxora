import type { Router } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';
import type { RateLimiter } from '../../infrastructure/rateLimit/rateLimit.types.js';
import type { TokenService } from '../auth/services/token.service.js';
import type { RoomMembershipReader } from '../rooms/rooms.types.js';
import type { PollEntity, PollRepository } from './polls.types.js';
import { MongoosePollRepository } from './repositories/mongoosePoll.repository.js';
import { createPollsRouter } from './routes/poll.routes.js';
import { PollService } from './services/poll.service.js';

export interface CreatePollsModuleOptions {
  env: AppEnv;
  logger: AppLogger;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
  roomMembershipReader: RoomMembershipReader;
  pollRepository?: PollRepository;
  nowFn?: () => Date;
  onPollPublished?: (poll: PollEntity) => Promise<void> | void;
  onPollClosed?: (poll: PollEntity) => Promise<void> | void;
}

export interface PollsModule {
  pollsRouter: Router;
  pollService: PollService;
  pollRepository: PollRepository;
}

export function createPollsModule(options: CreatePollsModuleOptions): PollsModule {
  const pollRepository = options.pollRepository ?? new MongoosePollRepository();

  const pollService = new PollService({
    pollRepository,
    roomMembershipReader: options.roomMembershipReader,
    logger: options.logger,
    ...(options.nowFn ? { nowFn: options.nowFn } : {}),
    ...(options.onPollPublished ? { onPollPublished: options.onPollPublished } : {}),
    ...(options.onPollClosed ? { onPollClosed: options.onPollClosed } : {}),
  });

  const pollsRouter = createPollsRouter({
    env: options.env,
    pollService,
    tokenService: options.tokenService,
    rateLimiter: options.rateLimiter,
  });

  return {
    pollsRouter,
    pollService,
    pollRepository,
  };
}
