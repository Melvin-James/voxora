import type { Router } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';
import type { RateLimiter } from '../../infrastructure/rateLimit/rateLimit.types.js';
import type { TokenService } from '../auth/services/token.service.js';
import { MongooseRoomRepository } from './repositories/mongooseRoom.repository.js';
import type { RoomRepository } from './rooms.types.js';
import { createRoomsRouter } from './routes/room.routes.js';
import { RoomService } from './services/room.service.js';

export interface CreateRoomsModuleOptions {
  env: AppEnv;
  logger: AppLogger;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
  roomRepository?: RoomRepository;
  generateCodeFn?: () => string;
  nowFn?: () => Date;
  onMemberLeftRoom?: (roomId: string, userId: string) => Promise<void> | void;
}

export interface RoomsModule {
  roomsRouter: Router;
  roomService: RoomService;
  roomRepository: RoomRepository;
}

export function createRoomsModule(options: CreateRoomsModuleOptions): RoomsModule {
  const roomRepository = options.roomRepository ?? new MongooseRoomRepository();

  const roomService = new RoomService({
    roomRepository,
    logger: options.logger,
    ...(options.generateCodeFn ? { generateCodeFn: options.generateCodeFn } : {}),
    ...(options.nowFn ? { nowFn: options.nowFn } : {}),
    ...(options.onMemberLeftRoom ? { onMemberLeftRoom: options.onMemberLeftRoom } : {}),
  });

  const roomsRouter = createRoomsRouter({
    env: options.env,
    roomService,
    tokenService: options.tokenService,
    rateLimiter: options.rateLimiter,
  });

  return {
    roomsRouter,
    roomService,
    roomRepository,
  };
}
