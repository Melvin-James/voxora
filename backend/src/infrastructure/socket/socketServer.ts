import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { AppError } from '../../common/errors/AppError.js';
import type { TokenService } from '../../modules/auth/services/token.service.js';
import type { RoomMembershipReader } from '../../modules/rooms/rooms.types.js';
import type { AppLogger } from '../logger/logger.js';
import { SocketRateLimitError, type SocketRateLimiter } from '../rateLimit/socketRateLimiter.js';
import {
  getRoomSocketChannel,
  getUserSocketChannel,
  SOCKET_LIFECYCLE_EVENTS,
  SOCKET_POLL_EVENTS,
  SOCKET_ROOM_EVENTS,
  type ClientToServerEvents,
  type InterServerEvents,
  type ServerToClientEvents,
  type SocketData,
  type SocketPollResultsUpdatedPayload,
  type SocketRoomAck,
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
  roomMembershipReader?: RoomMembershipReader;
  requireOriginHeader?: boolean;
}

const roomSocketPayloadSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(/^[a-fA-F0-9]{24}$/, 'Invalid room ID format'),
});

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

function sendAck(ack: ((res: SocketRoomAck) => void) | undefined, response: SocketRoomAck): void {
  if (typeof ack === 'function') {
    ack(response);
  }
}

export async function evictUserFromRoomSockets(
  io: VoxoraSocketServer,
  roomId: string,
  userId: string,
): Promise<void> {
  await io.in(getUserSocketChannel(userId)).socketsLeave(getRoomSocketChannel(roomId));
}

export function createSocketPollRealtimePublisher(getIo: () => VoxoraSocketServer | null): {
  publishPollResultsUpdated(params: {
    roomId: string;
    pollId: string;
    ownerId: string;
    payload: SocketPollResultsUpdatedPayload;
    filterEntitledUserIds?: (candidateUserIds: string[]) => Promise<Set<string>>;
  }): Promise<void>;
} {
  return {
    async publishPollResultsUpdated(params) {
      const io = getIo();
      if (!io) {
        return;
      }

      const roomChannel = getRoomSocketChannel(params.roomId);

      // Once closed, every authorized room member in the room channel may see final results.
      if (params.payload.status === 'closed') {
        io.to(roomChannel).emit(SOCKET_POLL_EVENTS.RESULTS_UPDATED, params.payload);
        return;
      }

      if (params.payload.status !== 'active') {
        return;
      }

      const sockets = await io.in(roomChannel).fetchSockets();
      if (sockets.length === 0) {
        return;
      }

      const nonOwnerUserIds = Array.from(
        new Set(
          sockets.map((sock) => sock.data.user.userId).filter((uid) => uid !== params.ownerId),
        ),
      );

      const votedUserIds =
        params.filterEntitledUserIds && nonOwnerUserIds.length > 0
          ? await params.filterEntitledUserIds(nonOwnerUserIds)
          : new Set<string>();

      for (const sock of sockets) {
        const socketUserId = sock.data.user.userId;
        if (socketUserId === params.ownerId || votedUserIds.has(socketUserId)) {
          sock.emit(SOCKET_POLL_EVENTS.RESULTS_UPDATED, params.payload);
        }
      }
    },
  };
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
    void socket.join(getUserSocketChannel(userId));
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

    socket.on(SOCKET_ROOM_EVENTS.JOIN, async (rawPayload, ack) => {
      const parsed = roomSocketPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        const errorPayload = {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Invalid room ID format',
        };
        socket.emit(SOCKET_ROOM_EVENTS.ERROR, errorPayload);
        sendAck(ack, { ok: false, error: errorPayload });
        return;
      }

      const { roomId } = parsed.data;
      if (!options.roomMembershipReader) {
        const errorPayload = {
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: 'Room verification is unavailable',
        };
        socket.emit(SOCKET_ROOM_EVENTS.ERROR, { ...errorPayload, roomId });
        sendAck(ack, { ok: false, error: errorPayload });
        return;
      }

      try {
        const role = await options.roomMembershipReader.findMembershipRole(roomId, userId);
        if (!role) {
          const errorPayload = {
            code: ERROR_CODES.ROOM_ACCESS_DENIED,
            message: 'You do not have access to this room',
          };
          socket.emit(SOCKET_ROOM_EVENTS.ERROR, { ...errorPayload, roomId });
          sendAck(ack, { ok: false, error: errorPayload });
          return;
        }

        await socket.join(getRoomSocketChannel(roomId));
        sendAck(ack, { ok: true, roomId });
      } catch (error) {
        options.logger.error(
          { socketId: socket.id, userId, roomId, err: error },
          'Socket room membership verification failed',
        );
        const errorPayload = {
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: 'Unable to verify room membership',
        };
        socket.emit(SOCKET_ROOM_EVENTS.ERROR, { ...errorPayload, roomId });
        sendAck(ack, { ok: false, error: errorPayload });
      }
    });

    socket.on(SOCKET_ROOM_EVENTS.LEAVE, async (rawPayload, ack) => {
      const parsed = roomSocketPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sendAck(ack, {
          ok: false,
          error: {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: 'Invalid room ID format',
          },
        });
        return;
      }

      const { roomId } = parsed.data;
      await socket.leave(getRoomSocketChannel(roomId));
      sendAck(ack, { ok: true, roomId });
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
