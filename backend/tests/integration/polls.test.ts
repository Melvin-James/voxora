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
import { createPollsModule } from '../../src/modules/polls/polls.module.js';
import { InMemoryPollRepository } from '../../src/modules/polls/repositories/inMemoryPoll.repository.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createPollsTestApp(options?: {
  envOverrides?: Partial<AppEnv>;
  rateLimiter?: RateLimiter;
  nowFn?: () => Date;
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
  const pollRepository = new InMemoryPollRepository();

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

  const pollsModule = createPollsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    pollRepository,
    ...(options?.nowFn ? { nowFn: options.nowFn } : {}),
  });

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
    pollsRouter: pollsModule.pollsRouter,
  });

  return {
    app,
    env,
    emailProvider,
    userRepository,
    roomRepository,
    pollRepository,
  };
}

async function registerAndAuthenticate(
  app: ReturnType<typeof createApp>,
  emailProvider: MockEmailProvider,
  params: { displayName: string; email: string },
) {
  await request(app).post('/api/v1/auth/register').send({
    displayName: params.displayName,
    email: params.email,
    password: 'StrongPassword!1',
    confirmPassword: 'StrongPassword!1',
  });
  const otp = emailProvider.getLatestForEmail(params.email, 'registration')!.otp;
  const verifyRes = await request(app)
    .post('/api/v1/auth/verify-email')
    .send({ email: params.email, otp });
  expect(verifyRes.status).toBe(200);
  return {
    accessToken: verifyRes.body.data.accessToken as string,
    userId: verifyRes.body.data.user.id as string,
  };
}

describe('Poll Management HTTP Integration Tests', () => {
  it('supports full owner lifecycle (create draft, edit preserving option IDs, publish, close) and member read-only access', async () => {
    const { app, emailProvider } = createPollsTestApp();

    const owner = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Alice Owner',
      email: 'alice.polls@example.com',
    });
    const member = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Bob Member',
      email: 'bob.polls@example.com',
    });
    const outsider = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Eve Outsider',
      email: 'eve.polls@example.com',
    });

    const createRoomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Architecture Forum' });
    expect(createRoomRes.status).toBe(201);
    const roomId = createRoomRes.body.data.id as string;
    const roomCode = createRoomRes.body.data.code as string;

    const joinRes = await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${member.accessToken}`)
      .send({ code: roomCode });
    expect(joinRes.status).toBe(201);

    // 1. Owner creates draft poll
    const createPollRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        question: 'Which architecture pattern fits next quarter?',
        options: ['Modular Monolith', 'Event-Driven Workers', 'Hybrid'],
      });
    expect(createPollRes.status).toBe(201);
    expect(createPollRes.body.success).toBe(true);
    const createdPoll = createPollRes.body.data;
    expect(createdPoll.status).toBe('draft');
    expect(createdPoll.publishedAt).toBeNull();
    expect(createdPoll.closedAt).toBeNull();
    expect(createdPoll.createdBy).toEqual({
      id: owner.userId,
      displayName: 'Alice Owner',
    });
    expect(createdPoll.options).toHaveLength(3);
    const keptOptionId = createdPoll.options[0].id as string;

    // 2 & 3. Member can list polls and view poll details
    const memberListRes = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${member.accessToken}`);
    expect(memberListRes.status).toBe(200);
    expect(memberListRes.body.data.polls).toHaveLength(1);
    expect(memberListRes.body.data.pagination).toEqual({
      limit: 20,
      hasMore: false,
      nextCursor: null,
    });

    const memberDetailRes = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${member.accessToken}`);
    expect(memberDetailRes.status).toBe(200);
    expect(memberDetailRes.body.data.question).toBe(createdPoll.question);

    // 4. Non-member cannot list, view, create, edit, publish, or close
    const outsiderList = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${outsider.accessToken}`);
    expect(outsiderList.status).toBe(403);
    expect(outsiderList.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    const outsiderDetail = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${outsider.accessToken}`);
    expect(outsiderDetail.status).toBe(403);
    expect(outsiderDetail.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    // 5 & 6. Member cannot create, edit, publish, or close
    const memberCreate = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${member.accessToken}`)
      .send({ question: 'Unauthorized', options: ['A', 'B'] });
    expect(memberCreate.status).toBe(403);
    expect(memberCreate.body.error.code).toBe(ERROR_CODES.FORBIDDEN);

    const memberEdit = await request(app)
      .patch(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${member.accessToken}`)
      .send({ question: 'Unauthorized edit' });
    expect(memberEdit.status).toBe(403);

    const memberPublish = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}/publish`)
      .set('Authorization', `Bearer ${member.accessToken}`);
    expect(memberPublish.status).toBe(403);

    const memberClose = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}/close`)
      .set('Authorization', `Bearer ${member.accessToken}`);
    expect(memberClose.status).toBe(403);

    // 7. Owner edits draft preserving keptOptionId and adding a new option
    const editRes = await request(app)
      .patch(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        question: 'Which backend architecture pattern fits Q1?',
        options: [
          { id: keptOptionId, text: 'Modular Monolith (TS)' },
          { text: 'GraphQL Federation' },
        ],
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.question).toBe('Which backend architecture pattern fits Q1?');
    expect(editRes.body.data.options).toHaveLength(2);
    expect(editRes.body.data.options[0]).toEqual({
      id: keptOptionId,
      text: 'Modular Monolith (TS)',
    });
    expect(editRes.body.data.options[1].id).toMatch(/^[a-f0-9]{24}$/);

    // 8. Owner publishes draft -> active
    const publishRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(publishRes.status).toBe(200);
    expect(publishRes.body.data.status).toBe('active');
    expect(publishRes.body.data.publishedAt).toBeTypeOf('string');
    expect(publishRes.body.data.closedAt).toBeNull();

    // 10. Active poll cannot be edited or republished
    const editActiveRes = await request(app)
      .patch(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ question: 'Edit active?' });
    expect(editActiveRes.status).toBe(409);
    expect(editActiveRes.body.error.code).toBe(ERROR_CODES.POLL_NOT_EDITABLE);

    // 9. Owner closes active poll
    const closeRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}/close`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.data.status).toBe('closed');
    expect(closeRes.body.data.closedAt).toBeTypeOf('string');

    // 11. Closed poll cannot be reopened or edited
    const reopenRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(reopenRes.status).toBe(409);
    expect(reopenRes.body.error.code).toBe(ERROR_CODES.POLL_INVALID_TRANSITION);

    const editClosedRes = await request(app)
      .patch(`/api/v1/rooms/${roomId}/polls/${createdPoll.id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ question: 'Edit closed?' });
    expect(editClosedRes.status).toBe(409);
    expect(editClosedRes.body.error.code).toBe(ERROR_CODES.POLL_NOT_EDITABLE);
  });

  it('handles validation errors, cross-room access, cursor pagination, status filters, and concurrency', async () => {
    let clockMs = 1_750_000_000_000;
    const { app, emailProvider, pollRepository } = createPollsTestApp({
      nowFn: () => new Date((clockMs += 1000)),
    });

    const owner = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Carol Host',
      email: 'carol.polls@example.com',
    });

    const roomARes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Room A' });
    const roomAId = roomARes.body.data.id as string;

    const roomBRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Room B' });
    const roomBId = roomBRes.body.data.id as string;

    // 12. Invalid roomId / pollId and unauthenticated access
    const unauth = await request(app).get(`/api/v1/rooms/${roomAId}/polls`);
    expect(unauth.status).toBe(401);

    const badRoomId = await request(app)
      .get('/api/v1/rooms/invalid-id/polls')
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(badRoomId.status).toBe(400);
    expect(badRoomId.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    const badPollId = await request(app)
      .get(`/api/v1/rooms/${roomAId}/polls/invalid-poll`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(badPollId.status).toBe(400);
    expect(badPollId.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    // Duplicate options and empty question rejected
    const dupRes = await request(app)
      .post(`/api/v1/rooms/${roomAId}/polls`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ question: 'Dup options?', options: ['Alpha', ' alpha '] });
    expect(dupRes.status).toBe(400);
    expect(dupRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    // Create 3 polls in Room A (1 draft, 1 active, 1 closed) for pagination & status filtering
    const p1 = (
      await request(app)
        .post(`/api/v1/rooms/${roomAId}/polls`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ question: 'Poll 1', options: ['1A', '1B'] })
    ).body.data;
    const p2 = (
      await request(app)
        .post(`/api/v1/rooms/${roomAId}/polls`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ question: 'Poll 2', options: ['2A', '2B'] })
    ).body.data;
    const p3 = (
      await request(app)
        .post(`/api/v1/rooms/${roomAId}/polls`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ question: 'Poll 3', options: ['3A', '3B'] })
    ).body.data;

    await request(app)
      .post(`/api/v1/rooms/${roomAId}/polls/${p2.id}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    await request(app)
      .post(`/api/v1/rooms/${roomAId}/polls/${p3.id}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    await request(app)
      .post(`/api/v1/rooms/${roomAId}/polls/${p3.id}/close`)
      .set('Authorization', `Bearer ${owner.accessToken}`);

    // Cross-room poll lookup returns 404 even when owner owns both rooms
    const crossRoomGet = await request(app)
      .get(`/api/v1/rooms/${roomBId}/polls/${p1.id}`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(crossRoomGet.status).toBe(404);
    expect(crossRoomGet.body.error.code).toBe(ERROR_CODES.POLL_NOT_FOUND);

    // 13. Cursor pagination & status filter
    const page1 = await request(app)
      .get(`/api/v1/rooms/${roomAId}/polls?limit=2`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data.polls.map((p: { id: string }) => p.id)).toEqual([p3.id, p2.id]);
    expect(page1.body.data.pagination.hasMore).toBe(true);
    expect(page1.body.data.pagination.nextCursor).toBeTypeOf('string');

    const page2 = await request(app)
      .get(
        `/api/v1/rooms/${roomAId}/polls?limit=2&cursor=${encodeURIComponent(page1.body.data.pagination.nextCursor)}`,
      )
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(page2.status).toBe(200);
    expect(page2.body.data.polls.map((p: { id: string }) => p.id)).toEqual([p1.id]);
    expect(page2.body.data.pagination.hasMore).toBe(false);
    expect(page2.body.data.pagination.nextCursor).toBeNull();

    const activeFilter = await request(app)
      .get(`/api/v1/rooms/${roomAId}/polls?status=active`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(activeFilter.status).toBe(200);
    expect(activeFilter.body.data.polls.map((p: { id: string }) => p.id)).toEqual([p2.id]);

    const invalidCursorRes = await request(app)
      .get(`/api/v1/rooms/${roomAId}/polls?cursor=badcursor`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(invalidCursorRes.status).toBe(400);
    expect(invalidCursorRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    // 14. Concurrent HTTP publish requests: one 200, one 409
    let delayOnce = true;
    pollRepository.beforePublish = async () => {
      if (delayOnce) {
        delayOnce = false;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    const [race1, race2] = await Promise.all([
      request(app)
        .post(`/api/v1/rooms/${roomAId}/polls/${p1.id}/publish`)
        .set('Authorization', `Bearer ${owner.accessToken}`),
      request(app)
        .post(`/api/v1/rooms/${roomAId}/polls/${p1.id}/publish`)
        .set('Authorization', `Bearer ${owner.accessToken}`),
    ]);
    pollRepository.beforePublish = undefined;

    const statuses = [race1.status, race2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const nonExistentId = new mongoose.Types.ObjectId().toString();
    const missingPublish = await request(app)
      .post(`/api/v1/rooms/${roomAId}/polls/${nonExistentId}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(missingPublish.status).toBe(404);
    expect(missingPublish.body.error.code).toBe(ERROR_CODES.POLL_NOT_FOUND);
  });

  it('enforces poll creation rate limits and fails closed when Redis rate limiter is unavailable', async () => {
    const rateLimitedApp = createPollsTestApp({
      envOverrides: {
        rateLimit: {
          ...createTestEnv().rateLimit,
          pollCreateIp: { max: 2, windowSeconds: 900 },
          pollCreateUser: { max: 2, windowSeconds: 900 },
        },
      },
    });

    const owner = await registerAndAuthenticate(rateLimitedApp.app, rateLimitedApp.emailProvider, {
      displayName: 'Rate User',
      email: 'ratelimit.polls@example.com',
    });

    const roomId = (
      await request(rateLimitedApp.app)
        .post('/api/v1/rooms')
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ name: 'Rate Room' })
    ).body.data.id as string;

    for (let i = 0; i < 2; i += 1) {
      const okRes = await request(rateLimitedApp.app)
        .post(`/api/v1/rooms/${roomId}/polls`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ question: `Poll ${i}`, options: ['Yes', 'No'] });
      expect(okRes.status).toBe(201);
    }

    const blockedRes = await request(rateLimitedApp.app)
      .post(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ question: 'Poll 3', options: ['Yes', 'No'] });
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers['retry-after']).toBeDefined();
    expect(blockedRes.body.error.code).toBe(ERROR_CODES.RATE_LIMIT_EXCEEDED);

    // Fail closed when Redis-backed rate limiter is unavailable
    const closedRateLimiter = new RedisRateLimiter({
      redisClient: {
        isOpen: true,
        eval: async () => {
          throw new Error('Redis unreachable');
        },
      } as never,
      failMode: 'closed',
      logger: createLogger({ appName: 'poll-rl-test', level: 'silent' }),
    });

    const unavailableApp = createPollsTestApp({ rateLimiter: closedRateLimiter });
    const unavailableRes = await request(unavailableApp.app)
      .post(`/api/v1/rooms/${new mongoose.Types.ObjectId().toString()}/polls`)
      .send({ question: 'Redis down?', options: ['A', 'B'] });
    expect(unavailableRes.status).toBe(503);
    expect(unavailableRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });
});
