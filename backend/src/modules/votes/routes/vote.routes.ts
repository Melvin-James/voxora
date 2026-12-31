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
import { VoteController } from '../controllers/vote.controller.js';
import type { VoteService } from '../services/vote.service.js';
import { castVoteBodySchema, votePollItemParamsSchema } from '../votes.validators.js';

export interface CreateVotesRouterOptions {
  env: AppEnv;
  voteService: VoteService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
}

export function createVotesRouter(options: CreateVotesRouterOptions): Router {
  const { env, voteService, tokenService, rateLimiter } = options;
  const router = Router();
  const controller = new VoteController(voteService);

  const requireAuth = createAuthenticateHttpMiddleware(tokenService);

  const resolveAuthenticatedUserId = (_req: unknown, res: { locals: Record<string, unknown> }) => {
    const auth = res.locals.auth as { userId?: string } | undefined;
    return auth?.userId ?? null;
  };

  const voteSubmitIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'votes:submit:ip',
      rule: env.rateLimit.voteSubmitIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const voteSubmitUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'votes:submit:user',
      rule: env.rateLimit.voteSubmitUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const pollResultsIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'votes:read:ip',
      rule: env.rateLimit.pollResultsIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  router.post(
    API_ROUTES.ROOM_POLL_VOTES,
    voteSubmitIpRateLimit,
    requireAuth,
    voteSubmitUserRateLimit,
    validateRequest({ params: votePollItemParamsSchema, body: castVoteBodySchema }),
    controller.castVote,
  );

  router.get(
    API_ROUTES.ROOM_POLL_RESULTS,
    pollResultsIpRateLimit,
    requireAuth,
    validateRequest({ params: votePollItemParamsSchema }),
    controller.getPollResults,
  );

  return router;
}
