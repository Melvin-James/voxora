import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { io as createIoClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import {
  SOCKET_CHAT_EVENTS,
  SOCKET_ROOM_EVENTS,
  type SocketChatAck,
  type SocketChatMessageDeletedPayload,
  type SocketChatMessageNewPayload,
  type SocketChatMessageUpdatedPayload,
  type SocketChatPresenceUpdatePayload,
  type SocketChatTypingUpdatePayload,
  type SocketRoomAck,
} from '../../src/infrastructure/socket/socketEvents.js';
import {
  createSocketChatRealtimePublisher,
  createSocketServer,
  emitChatTypingUpdate,
  evictUserFromRoomSockets,
  type ChatSocketPresenceTypingContract,
  type VoxoraSocketServer,
} from '../../src/infrastructure/socket/socketServer.js';
import { createAuthModule } from '../../src/modules/auth/auth.module.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { InMemoryOtpStore } from '../../src/modules/auth/services/inMemoryOtpStore.js';
import { InMemoryPasswordResetGrantStore } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createChatModule } from '../../src/modules/chat/chat.module.js';
import type { ChatMessageResponsePayload } from '../../src/modules/chat/chat.types.js';
import { InMemoryChatRepository } from '../../src/modules/chat/repositories/inMemoryChat.repository.js';
import { InMemoryChatEphemeralStateStore } from '../../src/modules/chat/stores/inMemoryChatEphemeral.store.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { createTestEnv } from '../helpers/testEnv.js';

function connectAuthenticatedSocket(url: string, token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = createIoClient(url, {
      autoConnect: false,
      transports: ['websocket'],
      auth: { token },
      extraHeaders: { Origin: 'http://localhost:5173' },
      reconnection: false,
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.close();
      reject(err);
    });
    client.connect();
  });
}

function emitWithAck<T>(client: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => {
    client.emit(event, payload, (response: T) => resolve(response));
  });
}

function waitMs(ms = 60): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Real-Time Chat Socket.IO Integration Tests', () => {
  let httpServer: HttpServer | null = null;
  let io: VoxoraSocketServer | null = null;
  let disposeTyping: (() => void) | null = null;
  const openClients: ClientSocket[] = [];

  afterEach(async () => {
    disposeTyping?.();
    disposeTyping = null;
    for (const c of openClients.splice(0)) {
      c.close();
    }
    if (io) {
      await new Promise<void>((resolve) => io?.close(() => resolve()));
      io = null;
    }
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) =>
        httpServer?.close((err) => (err ? reject(err) : resolve())),
      );
    }
    httpServer = null;
  });

  async function setupServer(typingExpiryDelayMs = 200) {
    const env = createTestEnv({ corsOrigins: ['http://localhost:5173'] });
    const logger = createLogger({ appName: 'voxora-chat-socket-int', level: 'silent' });
    const userRepository = new InMemoryUserRepository();
    const otpStore = new InMemoryOtpStore();
    const passwordResetGrantStore = new InMemoryPasswordResetGrantStore();
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();
    const tokenRevocationStore = new InMemoryTokenRevocationStore();
    const emailProvider = new MockEmailProvider();
    const rateLimiter = new InMemoryRateLimiter();
    const roomRepository = new InMemoryRoomRepository({
      resolveOwnerDisplayName: async (ownerId) =>
        (await userRepository.findById(ownerId))?.displayName ?? null,
    });
    const chatRepository = new InMemoryChatRepository();
    const chatEphemeralStateStore = new InMemoryChatEphemeralStateStore();
    let presenceTypingRef: ChatSocketPresenceTypingContract | null = null;

    const authModule = createAuthModule({
      env,
      logger,
      redisClient: null,
      userRepository,
      otpStore,
      passwordResetGrantStore,
      refreshSessionRepository,
      tokenRevocationStore,
      rateLimiter,
      emailProvider,
    });

    const roomsModule = createRoomsModule({
      env,
      logger,
      tokenService: authModule.tokenService,
      rateLimiter,
      roomRepository,
      onMemberLeftRoom: async (roomId, userId) => {
        if (io) {
          await evictUserFromRoomSockets(io, roomId, userId, presenceTypingRef ?? undefined);
        }
      },
    });

    const chatRealtimePublisher = createSocketChatRealtimePublisher(
      () => io,
      () => presenceTypingRef,
    );

    const chatModule = createChatModule({
      env,
      logger,
      redisClient: null,
      tokenService: authModule.tokenService,
      rateLimiter,
      roomMembershipReader: roomRepository,
      chatRepository,
      chatEphemeralStateStore,
      realtimePublisher: chatRealtimePublisher,
      onTypingChanged: async (roomId, typingUsers) => {
        if (io) {
          await emitChatTypingUpdate(io, roomId, typingUsers);
        }
      },
      typingExpiryDelayMs,
    });
    presenceTypingRef = chatModule.presenceTypingService;
    disposeTyping = () => chatModule.presenceTypingService.dispose();

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      authRouter: authModule.authRouter,
      roomsRouter: roomsModule.roomsRouter,
      chatRouter: chatModule.chatRouter,
    });

    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      corsOrigins: env.corsOrigins,
      logger,
      tokenService: authModule.tokenService,
      socketRateLimiter: authModule.socketRateLimiter,
      roomMembershipReader: roomRepository,
      chatHandlerDeps: {
        chatService: chatModule.chatService,
        presenceTypingService: chatModule.presenceTypingService,
        rateLimiter,
        chatSendUserRule: env.rateLimit.chatSendUser,
        chatMutationUserRule: env.rateLimit.chatMutationUser,
      },
    });

    await new Promise<void>((resolve) => {
      httpServer?.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    return { url: `http://127.0.0.1:${addr.port}`, app, emailProvider };
  }

  async function createVerifiedUser(
    app: ReturnType<typeof createApp>,
    emailProvider: MockEmailProvider,
    displayName: string,
    email: string,
  ) {
    await request(app).post('/api/v1/auth/register').send({
      displayName,
      email,
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const latest = emailProvider.getLatestForEmail(email);
    const verify = await request(app).post('/api/v1/auth/verify-email').send({
      email,
      otp: latest?.otp,
    });
    return {
      userId: verify.body.data.user.id as string,
      token: verify.body.data.accessToken as string,
    };
  }

  it('handles room join/reject, multi-tab presence, idempotent sends, edit/delete broadcasts, typing self-exclusion & expiry, reconnect, and eviction', async () => {
    const { url, app, emailProvider } = await setupServer(150);

    const alice = await createVerifiedUser(app, emailProvider, 'Alice', 'alice.cs@example.com');
    const bob = await createVerifiedUser(app, emailProvider, 'Bob', 'bob.cs@example.com');
    const outsider = await createVerifiedUser(app, emailProvider, 'Eve', 'eve.cs@example.com');

    const roomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'Realtime Chat Room' });
    const roomId = roomRes.body.data.id as string;
    const roomCode = roomRes.body.data.code as string;

    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ code: roomCode });

    const aliceSock = await connectAuthenticatedSocket(url, alice.token);
    const bobTab1 = await connectAuthenticatedSocket(url, bob.token);
    const bobTab2 = await connectAuthenticatedSocket(url, bob.token);
    const outsiderSock = await connectAuthenticatedSocket(url, outsider.token);
    openClients.push(aliceSock, bobTab1, bobTab2, outsiderSock);

    const alicePresence: SocketChatPresenceUpdatePayload[] = [];
    const aliceMessages: SocketChatMessageNewPayload[] = [];
    const aliceEdits: SocketChatMessageUpdatedPayload[] = [];
    const aliceDeletes: SocketChatMessageDeletedPayload[] = [];
    const aliceTyping: SocketChatTypingUpdatePayload[] = [];

    const bobTab1Messages: SocketChatMessageNewPayload[] = [];
    const bobTab1Typing: SocketChatTypingUpdatePayload[] = [];
    const bobTab2Typing: SocketChatTypingUpdatePayload[] = [];
    const outsiderMessages: SocketChatMessageNewPayload[] = [];

    aliceSock.on(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, (p) => alicePresence.push(p));
    aliceSock.on(SOCKET_CHAT_EVENTS.MESSAGE_NEW, (p) => aliceMessages.push(p));
    aliceSock.on(SOCKET_CHAT_EVENTS.MESSAGE_UPDATED, (p) => aliceEdits.push(p));
    aliceSock.on(SOCKET_CHAT_EVENTS.MESSAGE_DELETED, (p) => aliceDeletes.push(p));
    aliceSock.on(SOCKET_CHAT_EVENTS.TYPING_UPDATE, (p) => aliceTyping.push(p));

    bobTab1.on(SOCKET_CHAT_EVENTS.MESSAGE_NEW, (p) => bobTab1Messages.push(p));
    bobTab1.on(SOCKET_CHAT_EVENTS.TYPING_UPDATE, (p) => bobTab1Typing.push(p));
    bobTab2.on(SOCKET_CHAT_EVENTS.TYPING_UPDATE, (p) => bobTab2Typing.push(p));
    outsiderSock.on(SOCKET_CHAT_EVENTS.MESSAGE_NEW, (p) => outsiderMessages.push(p));

    // Outsider cannot join room or send chat
    const outsiderJoin = await emitWithAck<SocketRoomAck>(outsiderSock, SOCKET_ROOM_EVENTS.JOIN, {
      roomId,
    });
    expect(outsiderJoin).toMatchObject({
      ok: false,
      error: { code: ERROR_CODES.ROOM_ACCESS_DENIED },
    });

    const outsiderSend = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      outsiderSock,
      SOCKET_CHAT_EVENTS.MESSAGE_SEND,
      { roomId, content: 'Sneak in', clientMessageId: 'outsider-client-1' },
    );
    expect(outsiderSend).toMatchObject({
      ok: false,
      error: { code: ERROR_CODES.ROOM_ACCESS_DENIED },
    });

    // Multi-tab authorized joins
    expect(
      (await emitWithAck<SocketRoomAck>(aliceSock, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketRoomAck>(bobTab1, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketRoomAck>(bobTab2, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    await waitMs();

    // Online count equals 2 despite Bob having 2 connected tabs
    expect(alicePresence[alicePresence.length - 1]?.onlineCount).toBe(2);

    // Send & duplicate retry
    const sendAck1 = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      aliceSock,
      SOCKET_CHAT_EVENTS.MESSAGE_SEND,
      { roomId, content: 'Live hello!', clientMessageId: 'socket-client-msg-1' },
    );
    expect(sendAck1.ok).toBe(true);
    if (!sendAck1.ok) {
      throw new Error('Expected send ack to succeed');
    }

    const sendRetryAck = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      aliceSock,
      SOCKET_CHAT_EVENTS.MESSAGE_SEND,
      { roomId, content: 'Live hello!', clientMessageId: 'socket-client-msg-1' },
    );
    expect(sendRetryAck.ok).toBe(true);
    if (sendRetryAck.ok) {
      expect(sendRetryAck.data.id).toBe(sendAck1.data.id);
    }

    await waitMs();
    // Broadcast arrived exactly once (retry did NOT duplicate chat:message:new)
    expect(aliceMessages).toHaveLength(1);
    expect(bobTab1Messages).toHaveLength(1);
    expect(outsiderMessages).toHaveLength(0);

    // Bob cannot edit Alice's message via socket
    const bobEditDenied = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      bobTab1,
      SOCKET_CHAT_EVENTS.MESSAGE_EDIT,
      { roomId, messageId: sendAck1.data.id, content: 'Bob tamper' },
    );
    expect(bobEditDenied).toMatchObject({ ok: false, error: { code: ERROR_CODES.FORBIDDEN } });

    // Alice edits & deletes -> broadcasts cleanly
    const editAck = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      aliceSock,
      SOCKET_CHAT_EVENTS.MESSAGE_EDIT,
      { roomId, messageId: sendAck1.data.id, content: 'Edited live hello!' },
    );
    expect(editAck.ok).toBe(true);

    const deleteAck = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      aliceSock,
      SOCKET_CHAT_EVENTS.MESSAGE_DELETE,
      { roomId, messageId: sendAck1.data.id },
    );
    expect(deleteAck.ok).toBe(true);
    await waitMs();

    expect(aliceEdits).toHaveLength(1);
    expect(aliceEdits[0]?.message.content).toBe('Edited live hello!');
    expect(aliceDeletes).toHaveLength(1);
    expect(aliceDeletes[0]).not.toHaveProperty('content');

    // Typing indicators: Bob starts typing on Tab 1 -> Alice sees Bob; Bob Tab 1 and Tab 2 exclude Bob
    bobTab1.emit(SOCKET_CHAT_EVENTS.TYPING_START, { roomId });
    await waitMs();
    expect(aliceTyping.some((e) => e.typingUsers.some((u) => u.userId === bob.userId))).toBe(true);
    expect(bobTab1Typing.every((e) => e.typingUsers.every((u) => u.userId !== bob.userId))).toBe(
      true,
    );
    expect(bobTab2Typing.every((e) => e.typingUsers.every((u) => u.userId !== bob.userId))).toBe(
      true,
    );

    // Auto-expiry clears typing automatically without explicit typing:stop
    await waitMs(220);
    expect(aliceTyping[aliceTyping.length - 1]?.typingUsers).toEqual([]);

    // Disconnecting Bob Tab 1 keeps Bob online (Tab 2 active); reconnecting restores join
    bobTab1.close();
    await waitMs();
    expect(alicePresence[alicePresence.length - 1]?.onlineCount).toBe(2);

    const bobTab1Reconnected = await connectAuthenticatedSocket(url, bob.token);
    openClients.push(bobTab1Reconnected);
    expect(
      (await emitWithAck<SocketRoomAck>(bobTab1Reconnected, SOCKET_ROOM_EVENTS.JOIN, { roomId }))
        .ok,
    ).toBe(true);
    await waitMs();

    // Typing before HTTP leave -> HTTP leave evicts ALL Bob tabs & clears typing + presence
    bobTab2.emit(SOCKET_CHAT_EVENTS.TYPING_START, { roomId });
    await waitMs();

    const leaveRes = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(leaveRes.status).toBe(200);
    await waitMs();

    expect(alicePresence[alicePresence.length - 1]?.onlineCount).toBe(1);
    expect(aliceTyping[aliceTyping.length - 1]?.typingUsers).toEqual([]);

    // Post-eviction socket send by Bob fails membership check
    const postEvictSend = await emitWithAck<SocketChatAck<ChatMessageResponsePayload>>(
      bobTab2,
      SOCKET_CHAT_EVENTS.MESSAGE_SEND,
      { roomId, content: 'After leave', clientMessageId: 'socket-client-post-evict' },
    );
    expect(postEvictSend).toMatchObject({
      ok: false,
      error: { code: ERROR_CODES.ROOM_ACCESS_DENIED },
    });
  });
});
