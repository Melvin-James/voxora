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
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createRoomsTestApp(options?: {
  envOverrides?: Partial<AppEnv>;
  rateLimiter?: RateLimiter;
  generateCodeFn?: () => string;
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
    ...(options?.generateCodeFn ? { generateCodeFn: options.generateCodeFn } : {}),
  });

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
  });

  return {
    app,
    env,
    emailProvider,
    userRepository,
    roomRepository,
    tokenService: authModule.tokenService,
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
    userId: verifyRes.body.data.user.id as string,
    accessToken: verifyRes.body.data.accessToken as string,
  };
}

describe('Rooms HTTP Integration Tests', () => {
  it('completes room create -> list -> join -> idempotent rejoin -> details -> leave -> owner leave lifecycle', async () => {
    const { app, emailProvider, roomRepository } = createRoomsTestApp();
    const userA = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Alice Owner',
      email: 'alice.room@example.com',
    });
    const userB = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Bob Member',
      email: 'bob.room@example.com',
    });
    const userC = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Charlie Outsider',
      email: 'charlie.room@example.com',
    });

    // Unauthenticated access denied
    expect((await request(app).get('/api/v1/rooms')).status).toBe(401);
    expect((await request(app).post('/api/v1/rooms').send({ name: 'Unauthorized' })).status).toBe(
      401,
    );
    expect((await request(app).post('/api/v1/rooms/join').send({ code: 'VX-7K9P2M' })).status).toBe(
      401,
    );

    // Invalid body returns 400 VALIDATION_ERROR with structured details
    const invalidCreate = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'A', role: 'owner' });
    expect(invalidCreate.status).toBe(400);
    expect(invalidCreate.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    // Create room -> creator becomes owner automatically
    const createRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({
        name: '  Engineering All-Hands  ',
        description: '  Monthly Q&A and voting  ',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data).toMatchObject({
      name: 'Engineering All-Hands',
      description: 'Monthly Q&A and voting',
      owner: { id: userA.userId, displayName: 'Alice Owner' },
      role: 'owner',
      memberCount: 1,
    });
    const roomId = createRes.body.data.id as string;
    const roomCode = createRes.body.data.code as string;
    expect(roomCode).toMatch(/^VX-[A-Z0-9]{6}$/);

    // Invalid room code returns 404 ROOM_NOT_FOUND
    const badCodeJoin = await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({ code: 'VX-NOTFND' });
    expect(badCodeJoin.status).toBe(404);
    expect(badCodeJoin.body.error.code).toBe(ERROR_CODES.ROOM_NOT_FOUND);

    // User B joins with normalized lowercase / no-hyphen code
    const joinRes = await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({ code: roomCode.replace('-', '').toLowerCase() });
    expect(joinRes.status).toBe(201);
    expect(joinRes.body.data.alreadyMember).toBe(false);
    expect(joinRes.body.data.room).toMatchObject({
      id: roomId,
      role: 'member',
      memberCount: 2,
      owner: { id: userA.userId, displayName: 'Alice Owner' },
    });

    // User B joins same room again -> 200 idempotent alreadyMember: true, no duplicate membership
    const rejoinRes = await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({ code: roomCode });
    expect(rejoinRes.status).toBe(200);
    expect(rejoinRes.body.data.alreadyMember).toBe(true);
    expect(rejoinRes.body.data.room.memberCount).toBe(2);
    expect(roomRepository.getMemberCountForRoom(roomId)).toBe(2);

    // My Rooms list for User A and User B
    const listA = await request(app)
      .get('/api/v1/rooms')
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(listA.status).toBe(200);
    expect(listA.body.data.rooms).toHaveLength(1);
    expect(listA.body.data.rooms[0]).toMatchObject({ id: roomId, role: 'owner', memberCount: 2 });

    const listB = await request(app)
      .get('/api/v1/rooms')
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(listB.status).toBe(200);
    expect(listB.body.data.rooms).toHaveLength(1);
    expect(listB.body.data.rooms[0]).toMatchObject({ id: roomId, role: 'member', memberCount: 2 });

    // Non-member denied details for existing room and nonexistent ObjectId uniformly
    const deniedExisting = await request(app)
      .get(`/api/v1/rooms/${roomId}`)
      .set('Authorization', `Bearer ${userC.accessToken}`);
    expect(deniedExisting.status).toBe(403);
    expect(deniedExisting.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    const deniedMissing = await request(app)
      .get(`/api/v1/rooms/${new mongoose.Types.ObjectId().toString()}`)
      .set('Authorization', `Bearer ${userC.accessToken}`);
    expect(deniedMissing.status).toBe(403);
    expect(deniedMissing.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    // Invalid ObjectId param returns 400 VALIDATION_ERROR
    expect(
      (
        await request(app)
          .get('/api/v1/rooms/not-an-id')
          .set('Authorization', `Bearer ${userA.accessToken}`)
      ).status,
    ).toBe(400);

    // Member can fetch details
    const detailB = await request(app)
      .get(`/api/v1/rooms/${roomId}`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(detailB.status).toBe(200);
    expect(detailB.body.data).toMatchObject({ id: roomId, role: 'member', code: roomCode });

    // Owner cannot leave while User B remains -> 409 ROOM_OWNER_CANNOT_LEAVE
    const ownerLeaveBlocked = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(ownerLeaveBlocked.status).toBe(409);
    expect(ownerLeaveBlocked.body.error.code).toBe(ERROR_CODES.ROOM_OWNER_CANNOT_LEAVE);

    // User B leaves cleanly
    const memberLeave = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(memberLeave.status).toBe(200);
    expect(memberLeave.body.data).toEqual({
      roomId,
      left: true,
      deletedRoom: false,
    });

    // Repeated leave is handled predictably (403 ROOM_ACCESS_DENIED) and B loses access
    const repeatedLeave = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(repeatedLeave.status).toBe(403);
    expect(repeatedLeave.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    const detailBAfterLeave = await request(app)
      .get(`/api/v1/rooms/${roomId}`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(detailBAfterLeave.status).toBe(403);

    // Owner leaves when no other members remain -> room safely deleted
    const soleOwnerLeave = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(soleOwnerLeave.status).toBe(200);
    expect(soleOwnerLeave.body.data).toEqual({
      roomId,
      left: true,
      deletedRoom: true,
    });
    expect(roomRepository.getRoomCount()).toBe(0);
  });

  it('rejects unverified accounts, handles concurrent joins safely, and rolls back failed member creation', async () => {
    const { app, emailProvider, tokenService, roomRepository } = createRoomsTestApp();

    // Pending unverified account cannot use room endpoints even if holding a signed token
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Pending User',
      email: 'pending.rooms@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const pendingToken = await tokenService.signAccessToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'pending.rooms@example.com',
      displayName: 'Pending User',
      authVersion: 0,
    });
    const pendingRes = await request(app)
      .get('/api/v1/rooms')
      .set('Authorization', `Bearer ${pendingToken}`);
    expect(pendingRes.status).toBe(401);

    const owner = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Owner',
      email: 'race.owner@example.com',
    });
    const joiner = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Joiner',
      email: 'race.joiner@example.com',
    });

    const created = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Concurrency Space' });
    const roomId = created.body.data.id as string;
    const roomCode = created.body.data.code as string;

    // Interpose async delay in join critical path so concurrent requests race before committing
    let pauseCount = 0;
    let releasePause!: () => void;
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    roomRepository.beforeJoinInsertMembership = async () => {
      pauseCount += 1;
      if (pauseCount === 3) {
        releasePause();
      }
      await pauseGate;
    };

    const [r1, r2, r3] = await Promise.all([
      request(app)
        .post('/api/v1/rooms/join')
        .set('Authorization', `Bearer ${joiner.accessToken}`)
        .send({ code: roomCode }),
      request(app)
        .post('/api/v1/rooms/join')
        .set('Authorization', `Bearer ${joiner.accessToken}`)
        .send({ code: roomCode }),
      request(app)
        .post('/api/v1/rooms/join')
        .set('Authorization', `Bearer ${joiner.accessToken}`)
        .send({ code: roomCode }),
    ]);
    roomRepository.beforeJoinInsertMembership = undefined;

    const createdCount = [r1, r2, r3].filter((r) => r.status === 201).length;
    const alreadyCount = [r1, r2, r3].filter((r) => r.status === 200).length;
    expect(createdCount).toBe(1);
    expect(alreadyCount).toBe(2);
    expect(roomRepository.getMemberCountForRoom(roomId)).toBe(2);

    // Failed owner membership insertion rolls back created room cleanly
    roomRepository.beforeInsertOwnerMembership = async () => {
      throw new Error('DB session abort');
    };
    const rollbackRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Should Rollback' });
    expect(rollbackRes.status).toBe(500);
    expect(roomRepository.getRoomCount()).toBe(1);
  });

  it('enforces create/join rate limits with 429 Retry-After and fails closed on Redis outage', async () => {
    const baseEnv = createTestEnv();
    const { app, emailProvider } = createRoomsTestApp({
      envOverrides: {
        rateLimit: {
          ...baseEnv.rateLimit,
          roomCreateIp: { max: 50, windowSeconds: 60 },
          roomCreateUser: { max: 2, windowSeconds: 60 },
          roomJoinIp: { max: 50, windowSeconds: 60 },
          roomJoinUser: { max: 2, windowSeconds: 60 },
        },
      },
    });

    const user = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'RL User',
      email: 'rl.rooms@example.com',
    });

    // Room creation user rate limit = 2 -> 3rd attempt returns 429 with Retry-After
    expect(
      (
        await request(app)
          .post('/api/v1/rooms')
          .set('Authorization', `Bearer ${user.accessToken}`)
          .send({ name: 'Room One' })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .post('/api/v1/rooms')
          .set('Authorization', `Bearer ${user.accessToken}`)
          .send({ name: 'Room Two' })
      ).status,
    ).toBe(201);
    const limitedCreate = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ name: 'Room Three' });
    expect(limitedCreate.status).toBe(429);
    expect(limitedCreate.headers['retry-after']).toBeDefined();
    expect(limitedCreate.body.error.code).toBe(ERROR_CODES.RATE_LIMIT_EXCEEDED);

    // Join-by-code user rate limit = 2 -> 3rd attempt returns 429
    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ code: 'VX-AAAAAA' });
    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ code: 'VX-BBBBBB' });
    const limitedJoin = await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ code: 'VX-CCCCCC' });
    expect(limitedJoin.status).toBe(429);
    expect(limitedJoin.headers['retry-after']).toBeDefined();

    // Closed Redis failure returns 503 SERVICE_UNAVAILABLE
    const closedLimiter = new RedisRateLimiter({
      redisClient: { isReady: false, eval: async () => [1, 1000] },
      logger: createLogger({ appName: 'test', level: 'silent' }),
      failMode: 'closed',
    });
    const { app: downApp } = createRoomsTestApp({ rateLimiter: closedLimiter });
    const downRes = await request(downApp).post('/api/v1/rooms/join').send({ code: 'VX-AAAAAA' });
    expect(downRes.status).toBe(503);
    expect(downRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });
});
