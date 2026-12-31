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
import { InMemoryVoteRepository } from '../../src/modules/votes/repositories/inMemoryVote.repository.js';
import { InMemoryVoteResultsStore } from '../../src/modules/votes/stores/inMemoryVoteResults.store.js';
import { createVotesModule } from '../../src/modules/votes/votes.module.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createVotingTestApp(options?: {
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
  const pollRepository = new InMemoryPollRepository();
  const voteRepository = new InMemoryVoteRepository(pollRepository);
  const voteResultsStore = new InMemoryVoteResultsStore();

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

  const votesModule = createVotesModule({
    env,
    logger,
    redisClient: null,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    voteRepository,
    voteResultsStore,
  });

  const pollsModule = createPollsModule({
    env,
    logger,
    tokenService: authModule.tokenService,
    rateLimiter,
    roomMembershipReader: roomRepository,
    pollRepository,
    onPollPublished: (poll) => votesModule.voteService.handlePollPublished(poll),
    onPollClosed: (poll) => votesModule.voteService.handlePollClosed(poll),
  });

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
    roomsRouter: roomsModule.roomsRouter,
    pollsRouter: pollsModule.pollsRouter,
    votesRouter: votesModule.votesRouter,
  });

  return {
    app,
    env,
    emailProvider,
    pollRepository,
    voteRepository,
    voteResultsStore,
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

describe('Single-Choice Voting HTTP Integration Tests', () => {
  it('enforces authorization, visibility policy, one-vote uniqueness, post-vote totals, and close behavior', async () => {
    const { app, emailProvider, voteResultsStore } = createVotingTestApp();

    const owner = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Alice Owner',
      email: 'alice.votes@example.com',
    });
    const memberA = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Bob Voter',
      email: 'bob.votes@example.com',
    });
    const memberB = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Cara Observer',
      email: 'cara.votes@example.com',
    });
    const outsider = await registerAndAuthenticate(app, emailProvider, {
      displayName: 'Eve Outsider',
      email: 'eve.votes@example.com',
    });

    const roomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Live Poll Room' });
    const roomId = roomRes.body.data.id as string;
    const roomCode = roomRes.body.data.code as string;

    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${memberA.accessToken}`)
      .send({ code: roomCode });
    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${memberB.accessToken}`)
      .send({ code: roomCode });

    const draftRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        question: 'Which feature next?',
        options: ['Live Chat', 'Analytics', 'Exports'],
      });
    const pollId = draftRes.body.data.id as string;
    const [opt1, opt2] = draftRes.body.data.options as Array<{ id: string }>;

    // Draft blocks voting and hides aggregate results
    const voteDraftRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/votes`)
      .set('Authorization', `Bearer ${memberA.accessToken}`)
      .send({ optionId: opt1!.id });
    expect(voteDraftRes.status).toBe(409);
    expect(voteDraftRes.body.error.code).toBe(ERROR_CODES.POLL_NOT_ACTIVE);

    const pubRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/publish`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(pubRes.status).toBe(200);

    // Non-member rejected on results and vote
    const outsiderRes = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${pollId}/results`)
      .set('Authorization', `Bearer ${outsider.accessToken}`);
    expect(outsiderRes.status).toBe(403);
    expect(outsiderRes.body.error.code).toBe(ERROR_CODES.ROOM_ACCESS_DENIED);

    // Ordinary member before voting cannot see aggregate counts
    const preVoteMemberResults = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${pollId}/results`)
      .set('Authorization', `Bearer ${memberA.accessToken}`);
    expect(preVoteMemberResults.status).toBe(200);
    expect(preVoteMemberResults.body.data.canViewResults).toBe(false);
    expect(preVoteMemberResults.body.data.totalVotes).toBeNull();
    expect(preVoteMemberResults.body.data.resultVersion).toBeNull();
    expect(
      preVoteMemberResults.body.data.options.every(
        (o: { votes: number | null; percentage: number | null }) =>
          o.votes === null && o.percentage === null,
      ),
    ).toBe(true);

    // Owner before voting sees live aggregate counts (0 votes)
    const preVoteOwnerResults = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${pollId}/results`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(preVoteOwnerResults.status).toBe(200);
    expect(preVoteOwnerResults.body.data.canViewResults).toBe(true);
    expect(preVoteOwnerResults.body.data.hasVoted).toBe(false);
    expect(preVoteOwnerResults.body.data.totalVotes).toBe(0);
    expect(preVoteOwnerResults.body.data.resultVersion).toBe(1);

    // MemberA votes for opt1
    const voteMemberARes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/votes`)
      .set('Authorization', `Bearer ${memberA.accessToken}`)
      .send({ optionId: opt1!.id });
    expect(voteMemberARes.status).toBe(201);
    expect(voteMemberARes.body.data.vote.optionId).toBe(opt1!.id);
    expect(voteMemberARes.body.data.results.canViewResults).toBe(true);
    expect(voteMemberARes.body.data.results.hasVoted).toBe(true);
    expect(voteMemberARes.body.data.results.selectedOptionId).toBe(opt1!.id);
    expect(voteMemberARes.body.data.results.totalVotes).toBe(1);
    expect(voteMemberARes.body.data.results.resultVersion).toBe(2);

    // Duplicate vote from MemberA rejected
    const dupRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/votes`)
      .set('Authorization', `Bearer ${memberA.accessToken}`)
      .send({ optionId: opt2!.id });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe(ERROR_CODES.VOTE_ALREADY_CAST);

    // Owner ALSO votes (allowed since room owner is a room member) during simulated Redis error
    voteResultsStore.beforeApplyVote = async () => {
      throw new Error('Redis unreachable');
    };
    const ownerVoteRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/votes`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ optionId: opt2!.id });
    voteResultsStore.beforeApplyVote = undefined;

    expect(ownerVoteRes.status).toBe(201);
    expect(ownerVoteRes.body.data.results.totalVotes).toBe(2);
    expect(ownerVoteRes.body.data.results.resultVersion).toBe(3);

    // Non-voter MemberB STILL cannot see counts while active
    const nonVoterActiveResults = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${pollId}/results`)
      .set('Authorization', `Bearer ${memberB.accessToken}`);
    expect(nonVoterActiveResults.body.data.canViewResults).toBe(false);
    expect(nonVoterActiveResults.body.data.totalVotes).toBeNull();

    // Owner closes poll -> non-voter MemberB can now see final results, future votes fail
    const closeRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/close`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(closeRes.status).toBe(200);

    const closedMemberBResults = await request(app)
      .get(`/api/v1/rooms/${roomId}/polls/${pollId}/results`)
      .set('Authorization', `Bearer ${memberB.accessToken}`);
    expect(closedMemberBResults.status).toBe(200);
    expect(closedMemberBResults.body.data.status).toBe('closed');
    expect(closedMemberBResults.body.data.canViewResults).toBe(true);
    expect(closedMemberBResults.body.data.hasVoted).toBe(false);
    expect(closedMemberBResults.body.data.totalVotes).toBe(2);
    expect(closedMemberBResults.body.data.options).toEqual([
      { optionId: opt1!.id, text: 'Live Chat', votes: 1, percentage: 50 },
      { optionId: opt2!.id, text: 'Analytics', votes: 1, percentage: 50 },
      { optionId: expect.any(String), text: 'Exports', votes: 0, percentage: 0 },
    ]);

    const lateVoteRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${pollId}/votes`)
      .set('Authorization', `Bearer ${memberB.accessToken}`)
      .send({ optionId: opt1!.id });
    expect(lateVoteRes.status).toBe(409);
    expect(lateVoteRes.body.error.code).toBe(ERROR_CODES.POLL_CLOSED);
  });

  it('enforces voting rate limits and fails closed on Redis rate-limit outages', async () => {
    const limited = createVotingTestApp({
      envOverrides: {
        rateLimit: {
          ...createTestEnv().rateLimit,
          voteSubmitIp: { max: 2, windowSeconds: 900 },
          voteSubmitUser: { max: 2, windowSeconds: 900 },
        },
      },
    });

    const owner = await registerAndAuthenticate(limited.app, limited.emailProvider, {
      displayName: 'Host',
      email: 'host.rl@example.com',
    });

    const roomId = (
      await request(limited.app)
        .post('/api/v1/rooms')
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ name: 'Rate Limit Room' })
    ).body.data.id as string;

    for (let i = 0; i < 2; i += 1) {
      const p = (
        await request(limited.app)
          .post(`/api/v1/rooms/${roomId}/polls`)
          .set('Authorization', `Bearer ${owner.accessToken}`)
          .send({ question: `Q${i}`, options: ['A', 'B'] })
      ).body.data;
      await request(limited.app)
        .post(`/api/v1/rooms/${roomId}/polls/${p.id}/publish`)
        .set('Authorization', `Bearer ${owner.accessToken}`);
      const res = await request(limited.app)
        .post(`/api/v1/rooms/${roomId}/polls/${p.id}/votes`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ optionId: p.options[0].id });
      expect(res.status).toBe(201);
    }

    const poll3 = (
      await request(limited.app)
        .post(`/api/v1/rooms/${roomId}/polls`)
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .send({ question: 'Q3', options: ['A', 'B'] })
    ).body.data;
    const blocked = await request(limited.app)
      .post(`/api/v1/rooms/${roomId}/polls/${poll3.id}/votes`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ optionId: poll3.options[0].id });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();

    // Fail-closed rate limit outage -> 503
    const closedLimiter = new RedisRateLimiter({
      redisClient: {
        isReady: true,
        eval: async () => {
          throw new Error('Redis down');
        },
      } as never,
      failMode: 'closed',
      logger: createLogger({ appName: 'vote-rl-down', level: 'silent' }),
    });
    const downApp = createVotingTestApp({ rateLimiter: closedLimiter });
    const downRes = await request(downApp.app)
      .post(
        `/api/v1/rooms/${new mongoose.Types.ObjectId().toString()}/polls/${new mongoose.Types.ObjectId().toString()}/votes`,
      )
      .send({ optionId: new mongoose.Types.ObjectId().toString() });
    expect(downRes.status).toBe(503);
    expect(downRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });
});
