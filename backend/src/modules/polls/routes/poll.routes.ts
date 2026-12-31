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
import { PollController } from '../controllers/poll.controller.js';
import {
  createPollBodySchema,
  editPollBodySchema,
  listRoomPollsQuerySchema,
  roomPollItemParamsSchema,
  roomPollsParamsSchema,
} from '../polls.validators.js';
import type { PollService } from '../services/poll.service.js';

export interface CreatePollsRouterOptions {
  env: AppEnv;
  pollService: PollService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
}

export function createPollsRouter(options: CreatePollsRouterOptions): Router {
  const { env, pollService, tokenService, rateLimiter } = options;
  const router = Router();
  const controller = new PollController(pollService);

  const requireAuth = createAuthenticateHttpMiddleware(tokenService);

  const resolveAuthenticatedUserId = (_req: unknown, res: { locals: Record<string, unknown> }) => {
    const auth = res.locals.auth as { userId?: string } | undefined;
    return auth?.userId ?? null;
  };

  const pollCreateIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'polls:create:ip',
      rule: env.rateLimit.pollCreateIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const pollCreateUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'polls:create:user',
      rule: env.rateLimit.pollCreateUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const pollMutationUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'polls:mutate:user',
      rule: env.rateLimit.pollMutationUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const pollReadIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'polls:read:ip',
      rule: env.rateLimit.sensitiveAuth,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  router.post(
    API_ROUTES.ROOM_POLLS,
    pollCreateIpRateLimit,
    requireAuth,
    pollCreateUserRateLimit,
    validateRequest({ params: roomPollsParamsSchema, body: createPollBodySchema }),
    controller.createPoll,
  );

  router.get(
    API_ROUTES.ROOM_POLLS,
    pollReadIpRateLimit,
    requireAuth,
    validateRequest({ params: roomPollsParamsSchema, query: listRoomPollsQuerySchema }),
    controller.listRoomPolls,
  );

  router.get(
    API_ROUTES.ROOM_POLL_BY_ID,
    pollReadIpRateLimit,
    requireAuth,
    validateRequest({ params: roomPollItemParamsSchema }),
    controller.getPollDetails,
  );

  router.patch(
    API_ROUTES.ROOM_POLL_BY_ID,
    pollReadIpRateLimit,
    requireAuth,
    pollMutationUserRateLimit,
    validateRequest({ params: roomPollItemParamsSchema, body: editPollBodySchema }),
    controller.updateDraftPoll,
  );

  router.post(
    API_ROUTES.ROOM_POLL_PUBLISH,
    pollReadIpRateLimit,
    requireAuth,
    pollMutationUserRateLimit,
    validateRequest({ params: roomPollItemParamsSchema }),
    controller.publishPoll,
  );

  router.post(
    API_ROUTES.ROOM_POLL_CLOSE,
    pollReadIpRateLimit,
    requireAuth,
    pollMutationUserRateLimit,
    validateRequest({ params: roomPollItemParamsSchema }),
    controller.closePoll,
  );

  return router;
}
