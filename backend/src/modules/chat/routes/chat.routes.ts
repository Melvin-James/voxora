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
import { ChatController } from '../controllers/chat.controller.js';
import type { ChatService } from '../services/chat.service.js';
import {
  editChatMessageBodySchema,
  listChatMessagesQuerySchema,
  roomChatMessageItemParamsSchema,
  roomChatParamsSchema,
  sendChatMessageBodySchema,
} from '../chat.validators.js';

export interface CreateChatRouterOptions {
  env: AppEnv;
  chatService: ChatService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
}

export function createChatRouter(options: CreateChatRouterOptions): Router {
  const { env, chatService, tokenService, rateLimiter } = options;
  const router = Router();
  const controller = new ChatController(chatService);

  const requireAuth = createAuthenticateHttpMiddleware(tokenService);

  const resolveAuthenticatedUserId = (_req: unknown, res: { locals: Record<string, unknown> }) => {
    const auth = res.locals.auth as { userId?: string } | undefined;
    return auth?.userId ?? null;
  };

  const chatSendIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'chat:send:ip',
      rule: env.rateLimit.chatSendIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const chatSendUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'chat:send:user',
      rule: env.rateLimit.chatSendUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  const chatReadIpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'chat:read:ip',
      rule: env.rateLimit.chatReadIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const chatMutationUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'chat:mutate:user',
      rule: env.rateLimit.chatMutationUser,
      resolveKey: resolveAuthenticatedUserId,
    },
  ]);

  router.post(
    API_ROUTES.ROOM_MESSAGES,
    chatSendIpRateLimit,
    requireAuth,
    chatSendUserRateLimit,
    validateRequest({ params: roomChatParamsSchema, body: sendChatMessageBodySchema }),
    controller.sendMessage,
  );

  router.get(
    API_ROUTES.ROOM_MESSAGES,
    chatReadIpRateLimit,
    requireAuth,
    validateRequest({ params: roomChatParamsSchema, query: listChatMessagesQuerySchema }),
    controller.listMessages,
  );

  router.patch(
    API_ROUTES.ROOM_MESSAGE_BY_ID,
    chatReadIpRateLimit,
    requireAuth,
    chatMutationUserRateLimit,
    validateRequest({ params: roomChatMessageItemParamsSchema, body: editChatMessageBodySchema }),
    controller.editMessage,
  );

  router.delete(
    API_ROUTES.ROOM_MESSAGE_BY_ID,
    chatReadIpRateLimit,
    requireAuth,
    chatMutationUserRateLimit,
    validateRequest({ params: roomChatMessageItemParamsSchema }),
    controller.deleteMessage,
  );

  return router;
}
