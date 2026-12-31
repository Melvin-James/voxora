import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import type { AppEnv } from '../../src/config/env.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import type { RateLimiter } from '../../src/infrastructure/rateLimit/rateLimit.types.js';
import { RedisRateLimiter } from '../../src/infrastructure/rateLimit/redisRateLimiter.js';
import { createAuthModule } from '../../src/modules/auth/auth.module.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { InMemoryOtpStore } from '../../src/modules/auth/services/inMemoryOtpStore.js';
import { InMemoryPasswordResetGrantStore } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createChatModule } from '../../src/modules/chat/chat.module.js';
import { InMemoryChatRepository } from '../../src/modules/chat/repositories/inMemoryChat.repository.js';
import { InMemoryChatEphemeralStateStore } from '../../src/modules/chat/stores/inMemoryChatEphemeral.store.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createChatTestApp(options?: {
  envOverrides?: Partial<AppEnv>;
  rateLimiter?: RateLimiter;
}) {
  const env = createTestEnv(options?.envOverrides);
  const logger = createLogger({ appName: env.appName, level: 'silent' });
  const userRepository = new InMemoryUserRepository();
  const otpStore = new InMemoryOtpStore();
  const passwordResetGrantStore = new InMemoryPasswordResetGrantStore();
  const refreshSessionRepository = new InMemoryRefreshSessionRepository();
  const tokenRevocationStore = new InMemoryTokenRevocationStore();
  const emailProvider = new MockEmailProvider();
  const rateLimiter = options?.rateLimiter ?? new InMemoryRateLimiter();
  const roomRepository = new InMemoryRoomRepository({
    resolveOwnerDisplayName: async (ownerId) =>
      (await userRepository.findById(ownerId))?.displayName ?? null,
  });
  const chatRepository = new InMemoryChatRepository();
  const chatEphemeralStateStore = new InMemoryChatEphemeralStateStore();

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
  });

  const chatModule = createChatModule({
    env,
    logger,
    redisClient: null,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    chatRepository,
    chatEphemeralStateStore,
  });

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
    chatRouter: chatModule.chatRouter,
  });

  return { app, emailProvider, chatRepository };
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
    token: verify.body.data.accessToken as string,
    userId: verify.body.data.user.id as string,
  };
}

describe('Room Chat HTTP Integration Tests', () => {
  it('supports idempotent concurrent sends, cursor pagination, edit/delete ownership, and soft-deleted history masking', async () => {
    const { app, emailProvider } = createChatTestApp();
    const alice = await createVerifiedUser(app, emailProvider, 'Alice', 'alice.chat@example.com');
    const bob = await createVerifiedUser(app, emailProvider, 'Bob', 'bob.chat@example.com');
    const eve = await createVerifiedUser(app, emailProvider, 'Eve', 'eve.chat@example.com');

    const roomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'Discussion Room' });
    const roomId = roomRes.body.data.id as string;
    const roomCode = roomRes.body.data.code as string;

    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ code: roomCode });

    // Unauthenticated & outsider requests fail closed
    const unauth = await request(app).get(`/api/v1/rooms/${roomId}/messages`);
    expect(unauth.status).toBe(401);

    const outsiderGet = await request(app)
      .get(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${eve.token}`);
    expect(outsiderGet.status).toBe(403);
    expect(outsiderGet.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    // Invalid IDs & whitespace-only content fail validation
    const invalidIdRes = await request(app)
      .get('/api/v1/rooms/invalid-room/messages')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(invalidIdRes.status).toBe(400);

    const blankRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: '   \n ', clientMessageId: 'client-msg-blank-01' });
    expect(blankRes.status).toBe(400);
    expect(blankRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    // Concurrent duplicate sends produce a single persisted record & return identical message ID
    const [concurrent1, concurrent2] = await Promise.all([
      request(app)
        .post(`/api/v1/rooms/${roomId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ content: 'Concurrent hello!', clientMessageId: 'client-msg-dup-001' }),
      request(app)
        .post(`/api/v1/rooms/${roomId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ content: 'Concurrent hello!', clientMessageId: 'client-msg-dup-001' }),
    ]);

    expect([concurrent1.status, concurrent2.status].sort()).toEqual([200, 201]);
    expect(concurrent1.body.data.id).toBe(concurrent2.body.data.id);

    const m2 = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ content: 'Message two', clientMessageId: 'client-msg-0002' });
    expect(m2.status).toBe(201);

    const m3 = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Message three', clientMessageId: 'client-msg-0003' });
    expect(m3.status).toBe(201);

    // Non-author cannot edit or delete Alice's message
    const nonAuthorEdit = await request(app)
      .patch(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ content: 'Hijack' });
    expect(nonAuthorEdit.status).toBe(403);
    expect(nonAuthorEdit.body.error.code).toBe(ERROR_CODES.FORBIDDEN);

    const nonAuthorDelete = await request(app)
      .delete(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(nonAuthorDelete.status).toBe(403);

    // Author edit updates content and sets editedAt
    const editedRes = await request(app)
      .patch(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Message three (updated)' });
    expect(editedRes.status).toBe(200);
    expect(editedRes.body.data.content).toBe('Message three (updated)');
    expect(editedRes.body.data.editedAt).toBeTruthy();

    // Author soft delete removes content cleanly; repeated delete is safe; edit after delete rejected
    const deletedRes = await request(app)
      .delete(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(deletedRes.status).toBe(200);
    expect(deletedRes.body.data.deleted).toBe(true);
    expect(deletedRes.body.data.content).toBeNull();

    const repeatDelete = await request(app)
      .delete(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(repeatDelete.status).toBe(200);
    expect(repeatDelete.body.data.id).toBe(m3.body.data.id);

    const editDeleted = await request(app)
      .patch(`/api/v1/rooms/${roomId}/messages/${m3.body.data.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Edit deleted' });
    expect(editDeleted.status).toBe(409);
    expect(editDeleted.body.error.code).toBe(ERROR_CODES.CHAT_MESSAGE_DELETED);

    // Missing message ID returns 404
    const missingId = new mongoose.Types.ObjectId().toString();
    const missingEdit = await request(app)
      .patch(`/api/v1/rooms/${roomId}/messages/${missingId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Missing' });
    expect(missingEdit.status).toBe(404);
    expect(missingEdit.body.error.code).toBe(ERROR_CODES.CHAT_MESSAGE_NOT_FOUND);

    // Cursor pagination retrieves all 3 unique messages across 2 pages and hides deleted content
    const page1 = await request(app)
      .get(`/api/v1/rooms/${roomId}/messages?limit=2`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data.messages).toHaveLength(2);
    expect(page1.body.data.messages[0].deleted).toBe(true);
    expect(page1.body.data.messages[0].content).toBeNull();
    expect(page1.body.data.messages[1].content).toBe('Message two');
    expect(page1.body.data.pagination.hasMore).toBe(true);

    const page2 = await request(app)
      .get(
        `/api/v1/rooms/${roomId}/messages?limit=2&cursor=${page1.body.data.pagination.nextCursor}`,
      )
      .set('Authorization', `Bearer ${bob.token}`);
    expect(page2.status).toBe(200);
    expect(page2.body.data.messages).toHaveLength(1);
    expect(page2.body.data.messages[0].content).toBe('Concurrent hello!');
    expect(page2.body.data.pagination.hasMore).toBe(false);
  });

  it('enforces chat send rate limits with 429 Retry-After and fails closed on Redis outage', async () => {
    const baseEnv = createTestEnv();
    const { app, emailProvider } = createChatTestApp({
      envOverrides: {
        rateLimit: {
          ...baseEnv.rateLimit,
          chatSendIp: { max: 2, windowSeconds: 60 },
          chatSendUser: { max: 2, windowSeconds: 60 },
        },
      },
    });

    const alice = await createVerifiedUser(app, emailProvider, 'Alice', 'alice.rl@example.com');
    const roomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'Rate Limit Chat' });
    const roomId = roomRes.body.data.id as string;

    const r1 = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Msg 1', clientMessageId: 'client-rl-0001' });
    const r2 = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Msg 2', clientMessageId: 'client-rl-0002' });
    const r3 = await request(app)
      .post(`/api/v1/rooms/${roomId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ content: 'Msg 3', clientMessageId: 'client-rl-0003' });

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(429);
    expect(r3.headers['retry-after']).toBeDefined();

    // Redis outage fails closed on rate-limited endpoints
    const failingRateLimiter = new RedisRateLimiter({
      redisClient: null,
      logger: createLogger({ appName: 'chat-rl-test', level: 'silent' }),
      failMode: 'closed',
    });
    const outageApp = createChatTestApp({ rateLimiter: failingRateLimiter });
    const outageRes = await request(outageApp.app)
      .post('/api/v1/rooms/507f1f77bcf86cd799439011/messages')
      .send({ content: 'Should fail closed', clientMessageId: 'client-outage-1' });
    expect(outageRes.status).toBe(503);
    expect(outageRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });
});
