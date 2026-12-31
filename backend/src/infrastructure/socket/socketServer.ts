import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { AppError, TooManyRequestsError } from '../../common/errors/AppError.js';
import { formatZodIssues } from '../../common/validation/formatZodIssues.js';
import type { RateLimitRuleConfig } from '../../config/env.js';
import type { TokenService } from '../../modules/auth/services/token.service.js';
import type {
  ChatMessageResponsePayload,
  ChatRealtimePublisher,
  RoomPresenceSnapshot,
  RoomPresenceUser,
  RoomTypingUser,
} from '../../modules/chat/chat.types.js';
import {
  socketDeleteChatMessageSchema,
  socketEditChatMessageSchema,
  socketSendChatMessageSchema,
  socketTypingSchema,
  type EditChatMessageRequestDto,
  type SendChatMessageRequestDto,
} from '../../modules/chat/chat.validators.js';
import type { AuthenticatedUser } from '../../modules/auth/auth.types.js';
import type { RoomMembershipReader } from '../../modules/rooms/rooms.types.js';
import type { AppLogger } from '../logger/logger.js';
import type { RateLimiter } from '../rateLimit/rateLimit.types.js';
import { SocketRateLimitError, type SocketRateLimiter } from '../rateLimit/socketRateLimiter.js';
import {
  getRoomSocketChannel,
  getUserSocketChannel,
  SOCKET_CHAT_EVENTS,
  SOCKET_LIFECYCLE_EVENTS,
  SOCKET_POLL_EVENTS,
  SOCKET_ROOM_EVENTS,
  type ClientToServerEvents,
  type InterServerEvents,
  type ServerToClientEvents,
  type SocketChatAck,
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

export interface ChatSocketServiceContract {
  sendMessage(
    user: AuthenticatedUser,
    roomId: string,
    input: SendChatMessageRequestDto,
  ): Promise<{ message: ChatMessageResponsePayload; isDuplicate: boolean }>;
  editMessage(
    user: AuthenticatedUser,
    roomId: string,
    messageId: string,
    input: EditChatMessageRequestDto,
  ): Promise<ChatMessageResponsePayload>;
  deleteMessage(
    user: AuthenticatedUser,
    roomId: string,
    messageId: string,
  ): Promise<ChatMessageResponsePayload>;
}

export interface ChatSocketPresenceTypingContract {
  joinRoom(
    roomId: string,
    socketId: string,
    user: RoomPresenceUser,
  ): Promise<{ presence: RoomPresenceSnapshot; typingUsers: RoomTypingUser[] }>;
  leaveRoomSocket(
    roomId: string,
    socketId: string,
    userId: string,
  ): Promise<{
    presence: RoomPresenceSnapshot;
    typingChanged: boolean;
    typingUsers: RoomTypingUser[];
  }>;
  evictUserFromRoom(
    roomId: string,
    userId: string,
  ): Promise<{
    presence: RoomPresenceSnapshot;
    typingChanged: boolean;
    typingUsers: RoomTypingUser[];
  }>;
  startTyping(
    roomId: string,
    socketId: string,
    user: RoomTypingUser,
  ): Promise<{ shouldBroadcast: boolean; typingUsers: RoomTypingUser[] }>;
  stopTyping(
    roomId: string,
    userId: string,
    socketId?: string,
  ): Promise<{ changed: boolean; typingUsers: RoomTypingUser[] }>;
}

export interface ChatSocketHandlerDeps {
  chatService: ChatSocketServiceContract;
  presenceTypingService?: ChatSocketPresenceTypingContract;
  rateLimiter?: RateLimiter;
  chatSendUserRule?: RateLimitRuleConfig;
  chatMutationUserRule?: RateLimitRuleConfig;
}

export interface SocketServerOptions {
  corsOrigins: string[];
  logger: AppLogger;
  tokenService: TokenService;
  socketRateLimiter: SocketRateLimiter;
  roomMembershipReader?: RoomMembershipReader;
  chatHandlerDeps?: ChatSocketHandlerDeps;
  requireOriginHeader?: boolean;
}

const ROOM_CHANNEL_PREFIX = 'room:';

const roomSocketPayloadSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(/^[a-fA-F0-9]{24}$/, 'Invalid room ID format')
    .transform((value) => value.toLowerCase()),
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

function sendAck<T>(ack: ((res: T) => void) | undefined, response: T): void {
  if (typeof ack === 'function') {
    ack(response);
  }
}

export async function emitChatTypingUpdate(
  io: VoxoraSocketServer,
  roomId: string,
  typingUsers: RoomTypingUser[],
): Promise<void> {
  const sockets = await io.in(getRoomSocketChannel(roomId)).fetchSockets();
  for (const sock of sockets) {
    const recipientUserId = sock.data.user.userId;
    sock.emit(SOCKET_CHAT_EVENTS.TYPING_UPDATE, {
      roomId,
      typingUsers: typingUsers.filter((typer) => typer.userId !== recipientUserId),
    });
  }
}

export async function evictUserFromRoomSockets(
  io: VoxoraSocketServer,
  roomId: string,
  userId: string,
  presenceTypingService?: Pick<ChatSocketPresenceTypingContract, 'evictUserFromRoom'>,
): Promise<void> {
  const roomChannel = getRoomSocketChannel(roomId);
  const userSockets = await io.in(getUserSocketChannel(userId)).fetchSockets();
  for (const sock of userSockets) {
    if (sock.rooms.has(roomChannel)) {
      sock.emit(SOCKET_ROOM_EVENTS.ERROR, {
        code: ERROR_CODES.ROOM_ACCESS_DENIED,
        message: 'You no longer have access to this room',
        roomId,
      });
    }
  }

  await io.in(getUserSocketChannel(userId)).socketsLeave(roomChannel);

  if (presenceTypingService) {
    const evicted = await presenceTypingService.evictUserFromRoom(roomId, userId);
    io.to(roomChannel).emit(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, evicted.presence);
    if (evicted.typingChanged) {
      await emitChatTypingUpdate(io, roomId, evicted.typingUsers);
    }
  }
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

export function createSocketChatRealtimePublisher(
  getIo: () => VoxoraSocketServer | null,
  getPresenceTypingService?: () => Pick<ChatSocketPresenceTypingContract, 'stopTyping'> | null,
): ChatRealtimePublisher {
  return {
    publishMessageCreated(message) {
      const io = getIo();
      if (!io) {
        return;
      }
      io.to(getRoomSocketChannel(message.roomId)).emit(SOCKET_CHAT_EVENTS.MESSAGE_NEW, {
        message,
      });
    },

    publishMessageUpdated(message) {
      const io = getIo();
      if (!io) {
        return;
      }
      io.to(getRoomSocketChannel(message.roomId)).emit(SOCKET_CHAT_EVENTS.MESSAGE_UPDATED, {
        message,
      });
    },

    publishMessageDeleted(payload) {
      const io = getIo();
      if (!io) {
        return;
      }
      io.to(getRoomSocketChannel(payload.roomId)).emit(SOCKET_CHAT_EVENTS.MESSAGE_DELETED, payload);
    },

    async clearUserTypingInRoom(roomId, userId) {
      const io = getIo();
      const presenceTypingService = getPresenceTypingService?.();
      if (!io || !presenceTypingService) {
        return;
      }
      const outcome = await presenceTypingService.stopTyping(roomId, userId);
      if (outcome.changed) {
        await emitChatTypingUpdate(io, roomId, outcome.typingUsers);
      }
    },
  };
}

function toSocketChatError<T>(error: unknown): SocketChatAck<T> {
  if (error instanceof TooManyRequestsError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      },
    };
  }

  if (error instanceof AppError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    };
  }

  return {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'Unable to complete chat action right now',
    },
  };
}

async function enforceUserRateLimit(
  rateLimiter: RateLimiter | undefined,
  scope: string,
  userId: string,
  rule: RateLimitRuleConfig | undefined,
): Promise<void> {
  if (!rateLimiter || !rule) {
    return;
  }

  const result = await rateLimiter.consume(`rl:${scope}:${userId}`, rule.max, rule.windowSeconds);
  if (!result.allowed) {
    throw new TooManyRequestsError(
      'Too many requests. Please try again later.',
      result.retryAfterSeconds,
      ERROR_CODES.RATE_LIMIT_EXCEEDED,
    );
  }
}

export function createSocketServer(
  httpServer: HttpServer,
  options: SocketServerOptions,
): VoxoraSocketServer {
  const io: VoxoraSocketServer = new SocketIOServer(httpServer, {
    maxHttpBufferSize: 100 * 1024,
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
    const { userId, displayName } = socket.data.user;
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

    const cleanupSocketRoomPresenceAndTyping = async (roomId: string): Promise<void> => {
      const presenceTypingService = options.chatHandlerDeps?.presenceTypingService;
      if (!presenceTypingService) {
        return;
      }

      try {
        const left = await presenceTypingService.leaveRoomSocket(roomId, socket.id, userId);
        const roomChannel = getRoomSocketChannel(roomId);
        io.to(roomChannel).emit(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, left.presence);
        if (left.typingChanged) {
          await emitChatTypingUpdate(io, roomId, left.typingUsers);
        }
      } catch (error) {
        options.logger.warn(
          { socketId: socket.id, userId, roomId, err: error },
          'Failed to clean up ephemeral chat room state',
        );
      }
    };

    socket.on(SOCKET_ROOM_EVENTS.JOIN, async (rawPayload, ack) => {
      const parsed = roomSocketPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        const errorPayload = {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Invalid room ID format',
        };
        socket.emit(SOCKET_ROOM_EVENTS.ERROR, errorPayload);
        sendAck<SocketRoomAck>(ack, { ok: false, error: errorPayload });
        return;
      }

      const { roomId } = parsed.data;
      if (!options.roomMembershipReader) {
        const errorPayload = {
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: 'Room verification is unavailable',
        };
        socket.emit(SOCKET_ROOM_EVENTS.ERROR, { ...errorPayload, roomId });
        sendAck<SocketRoomAck>(ack, { ok: false, error: errorPayload });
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
          sendAck<SocketRoomAck>(ack, { ok: false, error: errorPayload });
          return;
        }

        const roomChannel = getRoomSocketChannel(roomId);
        await socket.join(roomChannel);

        const presenceTypingService = options.chatHandlerDeps?.presenceTypingService;
        if (presenceTypingService) {
          try {
            const state = await presenceTypingService.joinRoom(roomId, socket.id, {
              userId,
              displayName,
            });
            io.to(roomChannel).emit(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, state.presence);
            const otherTypers = state.typingUsers.filter((typer) => typer.userId !== userId);
            if (otherTypers.length > 0) {
              socket.emit(SOCKET_CHAT_EVENTS.TYPING_UPDATE, {
                roomId,
                typingUsers: otherTypers,
              });
            }
          } catch (presenceErr) {
            options.logger.warn(
              { socketId: socket.id, userId, roomId, err: presenceErr },
              'Failed to update ephemeral room presence on join',
            );
          }
        }

        sendAck<SocketRoomAck>(ack, { ok: true, roomId });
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
        sendAck<SocketRoomAck>(ack, { ok: false, error: errorPayload });
      }
    });

    socket.on(SOCKET_ROOM_EVENTS.LEAVE, async (rawPayload, ack) => {
      const parsed = roomSocketPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sendAck<SocketRoomAck>(ack, {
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
      await cleanupSocketRoomPresenceAndTyping(roomId);
      sendAck<SocketRoomAck>(ack, { ok: true, roomId });
    });

    if (options.chatHandlerDeps) {
      const chatDeps = options.chatHandlerDeps;

      socket.on(SOCKET_CHAT_EVENTS.MESSAGE_SEND, async (rawPayload, ack) => {
        const parsed = socketSendChatMessageSchema.safeParse(rawPayload);
        if (!parsed.success) {
          sendAck<SocketChatAck<ChatMessageResponsePayload>>(ack, {
            ok: false,
            error: {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: 'Invalid message payload',
              details: formatZodIssues(parsed.error, 'body'),
            },
          });
          return;
        }

        try {
          await enforceUserRateLimit(
            chatDeps.rateLimiter,
            'chat:send:user',
            userId,
            chatDeps.chatSendUserRule,
          );

          const result = await chatDeps.chatService.sendMessage(
            socket.data.user,
            parsed.data.roomId,
            {
              content: parsed.data.content,
              clientMessageId: parsed.data.clientMessageId,
            },
          );
          sendAck(ack, { ok: true, data: result.message });
        } catch (error) {
          if (error instanceof AppError && error.code === ERROR_CODES.ROOM_ACCESS_DENIED) {
            await socket.leave(getRoomSocketChannel(parsed.data.roomId));
          }
          sendAck(ack, toSocketChatError<ChatMessageResponsePayload>(error));
        }
      });

      socket.on(SOCKET_CHAT_EVENTS.MESSAGE_EDIT, async (rawPayload, ack) => {
        const parsed = socketEditChatMessageSchema.safeParse(rawPayload);
        if (!parsed.success) {
          sendAck<SocketChatAck<ChatMessageResponsePayload>>(ack, {
            ok: false,
            error: {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: 'Invalid edit payload',
              details: formatZodIssues(parsed.error, 'body'),
            },
          });
          return;
        }

        try {
          await enforceUserRateLimit(
            chatDeps.rateLimiter,
            'chat:mutate:user',
            userId,
            chatDeps.chatMutationUserRule,
          );

          const updated = await chatDeps.chatService.editMessage(
            socket.data.user,
            parsed.data.roomId,
            parsed.data.messageId,
            { content: parsed.data.content },
          );
          sendAck(ack, { ok: true, data: updated });
        } catch (error) {
          if (error instanceof AppError && error.code === ERROR_CODES.ROOM_ACCESS_DENIED) {
            await socket.leave(getRoomSocketChannel(parsed.data.roomId));
          }
          sendAck(ack, toSocketChatError<ChatMessageResponsePayload>(error));
        }
      });

      socket.on(SOCKET_CHAT_EVENTS.MESSAGE_DELETE, async (rawPayload, ack) => {
        const parsed = socketDeleteChatMessageSchema.safeParse(rawPayload);
        if (!parsed.success) {
          sendAck<SocketChatAck<ChatMessageResponsePayload>>(ack, {
            ok: false,
            error: {
              code: ERROR_CODES.VALIDATION_ERROR,
              message: 'Invalid delete payload',
              details: formatZodIssues(parsed.error, 'body'),
            },
          });
          return;
        }

        try {
          await enforceUserRateLimit(
            chatDeps.rateLimiter,
            'chat:mutate:user',
            userId,
            chatDeps.chatMutationUserRule,
          );

          const deleted = await chatDeps.chatService.deleteMessage(
            socket.data.user,
            parsed.data.roomId,
            parsed.data.messageId,
          );
          sendAck(ack, { ok: true, data: deleted });
        } catch (error) {
          if (error instanceof AppError && error.code === ERROR_CODES.ROOM_ACCESS_DENIED) {
            await socket.leave(getRoomSocketChannel(parsed.data.roomId));
          }
          sendAck(ack, toSocketChatError<ChatMessageResponsePayload>(error));
        }
      });

      socket.on(SOCKET_CHAT_EVENTS.TYPING_START, async (rawPayload) => {
        const presenceTypingService = chatDeps.presenceTypingService;
        if (!presenceTypingService) {
          return;
        }

        const parsed = socketTypingSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return;
        }

        const { roomId } = parsed.data;
        const roomChannel = getRoomSocketChannel(roomId);
        if (!socket.rooms.has(roomChannel)) {
          socket.emit(SOCKET_ROOM_EVENTS.ERROR, {
            code: ERROR_CODES.ROOM_ACCESS_DENIED,
            message: 'Join the room before sending typing indicators',
            roomId,
          });
          return;
        }

        try {
          if (options.roomMembershipReader) {
            const role = await options.roomMembershipReader.findMembershipRole(roomId, userId);
            if (!role) {
              await socket.leave(roomChannel);
              await cleanupSocketRoomPresenceAndTyping(roomId);
              socket.emit(SOCKET_ROOM_EVENTS.ERROR, {
                code: ERROR_CODES.ROOM_ACCESS_DENIED,
                message: 'You do not have access to this room',
                roomId,
              });
              return;
            }
          }

          const outcome = await presenceTypingService.startTyping(roomId, socket.id, {
            userId,
            displayName,
          });
          if (outcome.shouldBroadcast) {
            await emitChatTypingUpdate(io, roomId, outcome.typingUsers);
          }
        } catch (error) {
          options.logger.warn(
            { socketId: socket.id, userId, roomId, err: error },
            'Failed to process typing start indicator',
          );
        }
      });

      socket.on(SOCKET_CHAT_EVENTS.TYPING_STOP, async (rawPayload) => {
        const presenceTypingService = chatDeps.presenceTypingService;
        if (!presenceTypingService) {
          return;
        }

        const parsed = socketTypingSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return;
        }

        const { roomId } = parsed.data;
        if (!socket.rooms.has(getRoomSocketChannel(roomId))) {
          return;
        }

        try {
          const outcome = await presenceTypingService.stopTyping(roomId, userId, socket.id);
          if (outcome.changed) {
            await emitChatTypingUpdate(io, roomId, outcome.typingUsers);
          }
        } catch (error) {
          options.logger.warn(
            { socketId: socket.id, userId, roomId, err: error },
            'Failed to process typing stop indicator',
          );
        }
      });
    }

    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECTING, () => {
      const joinedRooms = Array.from(socket.rooms)
        .filter((channel) => channel.startsWith(ROOM_CHANNEL_PREFIX))
        .map((channel) => channel.slice(ROOM_CHANNEL_PREFIX.length));

      for (const roomId of joinedRooms) {
        void cleanupSocketRoomPresenceAndTyping(roomId);
      }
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
