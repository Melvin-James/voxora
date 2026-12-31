import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { AppError } from '../../common/errors/AppError.js';
import type { TokenService } from '../../modules/auth/services/token.service.js';
import type { AppLogger } from '../logger/logger.js';
import { SocketRateLimitError, type SocketRateLimiter } from '../rateLimit/socketRateLimiter.js';
import {
  SOCKET_LIFECYCLE_EVENTS,
  type ClientToServerEvents,
  type InterServerEvents,
  type ServerToClientEvents,
  type SocketData,
} from './socketEvents.js';

export type VoxoraSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export interface SocketServerOptions {
  corsOrigins: string[];
  logger: AppLogger;
  tokenService: TokenService;
  socketRateLimiter: SocketRateLimiter;
  requireOriginHeader?: boolean;
}

function resolveHandshakeIp(socket: Socket): string {
  const forwardedFor = socket.handshake.headers['x-forwarded-for'];
  if (typeof forwardedFor === 'string' && forwardedFor.trim().length > 0) {
    const firstIp = forwardedFor.split(',')[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }
  return socket.handshake.address || 'unknown';
}

function extractHandshakeToken(socket: Socket): string | null {
  const authPayload = socket.handshake.auth as Record<string, unknown> | undefined;
  if (!authPayload || typeof authPayload.token !== 'string') {
    return null;
  }

  const trimmed = authPayload.token.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createSocketServer(
  httpServer: HttpServer,
  options: SocketServerOptions,
): VoxoraSocketServer {
  const io: VoxoraSocketServer = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) {
          if (options.requireOriginHeader) {
            callback(new Error('Origin is required'));
            return;
          }
          callback(null, true);
          return;
        }

        if (options.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }

        callback(new Error('Origin not allowed by Socket.IO CORS policy'));
      },
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const originHeader = socket.handshake.headers.origin;
      if (originHeader) {
        if (!options.corsOrigins.includes(originHeader)) {
          next(new Error(ERROR_CODES.CORS_FORBIDDEN));
          return;
        }
      } else if (options.requireOriginHeader) {
        next(new Error(ERROR_CODES.CORS_FORBIDDEN));
        return;
      }

      const ip = resolveHandshakeIp(socket);
      await options.socketRateLimiter.consumeHandshake(ip);

      const token = extractHandshakeToken(socket);
      if (!token) {
        next(new Error(ERROR_CODES.UNAUTHORIZED));
        return;
      }

      const authenticatedUser = await options.tokenService.verifyAccessToken(token);
      socket.data.requestId = socket.id;
      socket.data.user = authenticatedUser;
      next();
    } catch (error) {
      if (error instanceof SocketRateLimitError) {
        options.logger.warn(
          { socketId: socket.id, retryAfterSeconds: error.retryAfterSeconds },
          'Socket handshake rate limit exceeded',
        );
        next(new Error(ERROR_CODES.RATE_LIMIT_EXCEEDED));
        return;
      }

      if (error instanceof AppError) {
        options.logger.warn(
          { socketId: socket.id, code: error.code },
          'Socket handshake authentication rejected',
        );
        next(new Error(error.code));
        return;
      }

      options.logger.error({ socketId: socket.id, err: error }, 'Socket handshake failed');
      next(new Error(ERROR_CODES.UNAUTHORIZED));
    }
  });

  io.on(SOCKET_LIFECYCLE_EVENTS.CONNECTION, (socket) => {
    const { userId } = socket.data.user;
    options.logger.info({ socketId: socket.id, userId }, 'Authenticated socket client connected');

    socket.use(([eventName], next) => {
      void options.socketRateLimiter
        .consumeEvent(userId, socket.id)
        .then(() => next())
        .catch((error: unknown) => {
          if (error instanceof SocketRateLimitError) {
            options.logger.warn(
              {
                socketId: socket.id,
                userId,
                eventName,
                retryAfterSeconds: error.retryAfterSeconds,
              },
              'Socket event rate limit exceeded',
            );
            socket.emit(SOCKET_LIFECYCLE_EVENTS.SYSTEM_ERROR, {
              code: ERROR_CODES.RATE_LIMIT_EXCEEDED,
              message: error.message,
              retryAfterSeconds: error.retryAfterSeconds,
            });
            next(new Error(ERROR_CODES.RATE_LIMIT_EXCEEDED));
            return;
          }

          options.logger.error(
            { socketId: socket.id, userId, eventName, err: error },
            'Socket event rate-limit check failed',
          );
          socket.emit(SOCKET_LIFECYCLE_EVENTS.SYSTEM_ERROR, {
            code: ERROR_CODES.SERVICE_UNAVAILABLE,
            message: 'Real-time rate limiter unavailable',
          });
          next(new Error(ERROR_CODES.SERVICE_UNAVAILABLE));
        });
    });

    socket.on(SOCKET_LIFECYCLE_EVENTS.ERROR, (error) => {
      options.logger.error({ socketId: socket.id, userId, err: error }, 'Socket client error');
    });

    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, (reason) => {
      options.logger.info(
        { socketId: socket.id, userId, reason },
        'Authenticated socket client disconnected',
      );
    });
  });

  return io;
}
