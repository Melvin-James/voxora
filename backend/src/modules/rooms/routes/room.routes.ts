import { Router } from 'express';
import { API_ROUTES } from '../../../common/constants/apiRoutes.js';
import { validateRequest } from '../../../common/validation/validateRequest.js';
import type { AppEnv } from '../../../config/env.js';
import type { RateLimiter } from '../../../infrastructure/rateLimit/rateLimit.types.js';
import {
  createRateLimitMiddleware,
  resolveClientIp,
} from '../../../infrastructure/rateLimit/rateLimitMiddleware.js';
import { createAuthenticateHttpMiddleware } from '../../auth/middleware/authenticateHttp.js';
import type { TokenService } from '../../auth/services/token.service.js';
import { RoomController } from '../controllers/room.controller.js';
import {
  createRoomBodySchema,
  joinRoomBodySchema,
  roomIdParamsSchema,
} from '../rooms.validators.js';
import type { RoomService } from '../services/room.service.js';

export interface CreateRoomsRouterOptions {
  env: AppEnv;
  roomService: RoomService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
}

export function createRoomsRouter(options: CreateRoomsRouterOptions): Router {
  const { env, roomService, tokenService, rateLimiter } = options;
  const router = Router();
  const controller = new RoomController(roomService);

  const requireAuth = createAuthenticateHttpMiddleware(tokenService);

  const resolveAuthenticatedUserId = (_req: unknown, res: { locals: Record<string, unknown> }) => {
    const auth = res.locals.auth as { userId?: string } | undefined;
    return auth?.userId ?? null;
  };

  const roomCreateIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'rooms:create:ip',
      rule: env.rateLimit.roomCreateIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const roomCreateUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'rooms:create:user',
      rule: env.rateLimit.roomCreateUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const roomJoinIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'rooms:join:ip',
      rule: env.rateLimit.roomJoinIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const roomJoinUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'rooms:join:user',
      rule: env.rateLimit.roomJoinUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const roomReadIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'rooms:read:ip',
      rule: env.rateLimit.sensitiveAuth,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  router.post(
    API_ROUTES.ROOMS_ROOT,
    roomCreateIpRateLimit,
    requireAuth,
    roomCreateUserRateLimit,
    validateRequest({ body: createRoomBodySchema }),
    controller.createRoom,
  );

  router.get(API_ROUTES.ROOMS_ROOT, roomReadIpRateLimit, requireAuth, controller.listMyRooms);

  router.post(
    API_ROUTES.ROOMS_JOIN,
    roomJoinIpRateLimit,
    requireAuth,
    roomJoinUserRateLimit,
    validateRequest({ body: joinRoomBodySchema }),
    controller.joinRoom,
  );

  router.get(
    API_ROUTES.ROOMS_BY_ID,
    roomReadIpRateLimit,
    requireAuth,
    validateRequest({ params: roomIdParamsSchema }),
    controller.getRoomDetails,
  );

  router.delete(
    API_ROUTES.ROOMS_LEAVE,
    roomReadIpRateLimit,
    requireAuth,
    validateRequest({ params: roomIdParamsSchema }),
    controller.leaveRoom,
  );

  return router;
}
