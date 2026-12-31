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
  SOCKET_POLL_EVENTS,
  SOCKET_ROOM_EVENTS,
  type SocketPollResultsUpdatedPayload,
  type SocketRoomAck,
} from '../../src/infrastructure/socket/socketEvents.js';
import {
  createSocketPollRealtimePublisher,
  createSocketServer,
  evictUserFromRoomSockets,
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
import { createPollsModule } from '../../src/modules/polls/polls.module.js';
import { InMemoryPollRepository } from '../../src/modules/polls/repositories/inMemoryPoll.repository.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { createRoomsModule } from '../../src/modules/rooms/rooms.module.js';
import { InMemoryVoteRepository } from '../../src/modules/votes/repositories/inMemoryVote.repository.js';
import { InMemoryVoteResultsStore } from '../../src/modules/votes/stores/inMemoryVoteResults.store.js';
import { createVotesModule } from '../../src/modules/votes/votes.module.js';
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

describe('Real-Time Voting Socket.IO Visibility, Authorization & Multi-Tab Eviction', () => {
  let httpServer: HttpServer | null = null;
  let io: VoxoraSocketServer | null = null;
  const openClients: ClientSocket[] = [];

  afterEach(async () => {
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

  async function setupServer() {
    const env = createTestEnv({ corsOrigins: ['http://localhost:5173'] });
    const logger = createLogger({ appName: 'voxora-vote-socket-int', level: 'silent' });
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
    const pollRepository = new InMemoryPollRepository();
    const voteRepository = new InMemoryVoteRepository(pollRepository);
    const voteResultsStore = new InMemoryVoteResultsStore();
    let ioRef: VoxoraSocketServer | null = null;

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
        if (ioRef) {
          await evictUserFromRoomSockets(ioRef, roomId, userId);
        }
      },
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
      realtimePublisher: createSocketPollRealtimePublisher(() => ioRef),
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

    httpServer = createServer(app);
    io = createSocketServer(httpServer, {
      corsOrigins: env.corsOrigins,
      logger,
      tokenService: authModule.tokenService,
      socketRateLimiter: authModule.socketRateLimiter,
      roomMembershipReader: roomRepository,
    });
    ioRef = io;

    await new Promise<void>((resolve) => {
      httpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    return { app, emailProvider, url: `http://127.0.0.1:${addr.port}` };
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
    const otp = emailProvider.getLatestForEmail(email, 'registration')!.otp;
    const res = await request(app).post('/api/v1/auth/verify-email').send({ email, otp });
    return { token: res.body.data.accessToken as string, id: res.body.data.user.id as string };
  }

  it('authorizes room:join, isolates active broadcasts from non-voters, broadcasts closure to all, and evicts multi-tab leavers', async () => {
    const { app, emailProvider, url } = await setupServer();

    const owner = await createVerifiedUser(app, emailProvider, 'Alice', 'alice.sock@example.com');
    const voter = await createVerifiedUser(app, emailProvider, 'Bob', 'bob.sock@example.com');
    const nonVoter = await createVerifiedUser(app, emailProvider, 'Cara', 'cara.sock@example.com');
    const outsider = await createVerifiedUser(app, emailProvider, 'Eve', 'eve.sock@example.com');

    const roomRes = await request(app)
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Socket Poll Room' });
    const roomId = roomRes.body.data.id as string;
    const roomCode = roomRes.body.data.code as string;

    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${voter.token}`)
      .send({ code: roomCode });
    await request(app)
      .post('/api/v1/rooms/join')
      .set('Authorization', `Bearer ${nonVoter.token}`)
      .send({ code: roomCode });

    const poll = (
      await request(app)
        .post(`/api/v1/rooms/${roomId}/polls`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ question: 'Live update poll?', options: ['Yes', 'No'] })
    ).body.data;
    await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${poll.id}/publish`)
      .set('Authorization', `Bearer ${owner.token}`);

    const ownerSock = await connectAuthenticatedSocket(url, owner.token);
    const voterSockTab1 = await connectAuthenticatedSocket(url, voter.token);
    const voterSockTab2 = await connectAuthenticatedSocket(url, voter.token);
    const nonVoterSock = await connectAuthenticatedSocket(url, nonVoter.token);
    const outsiderSock = await connectAuthenticatedSocket(url, outsider.token);
    openClients.push(ownerSock, voterSockTab1, voterSockTab2, nonVoterSock, outsiderSock);

    // Outsider room:join rejected
    const outsiderJoinAck = await emitWithAck<SocketRoomAck>(
      outsiderSock,
      SOCKET_ROOM_EVENTS.JOIN,
      {
        roomId,
      },
    );
    expect(outsiderJoinAck).toEqual({
      ok: false,
      error: {
        code: ERROR_CODES.ROOM_ACCESS_DENIED,
        message: 'You do not have access to this room',
      },
    });

    // Invalid roomId rejected
    const badJoinAck = await emitWithAck<SocketRoomAck>(ownerSock, SOCKET_ROOM_EVENTS.JOIN, {
      roomId: 'bad-id',
    });
    expect(badJoinAck.ok).toBe(false);

    // Authorized joins succeed
    expect(
      (await emitWithAck<SocketRoomAck>(ownerSock, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketRoomAck>(voterSockTab1, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketRoomAck>(voterSockTab2, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketRoomAck>(nonVoterSock, SOCKET_ROOM_EVENTS.JOIN, { roomId })).ok,
    ).toBe(true);

    const ownerEvents: SocketPollResultsUpdatedPayload[] = [];
    const voterTab1Events: SocketPollResultsUpdatedPayload[] = [];
    const voterTab2Events: SocketPollResultsUpdatedPayload[] = [];
    const nonVoterEvents: SocketPollResultsUpdatedPayload[] = [];
    const outsiderEvents: SocketPollResultsUpdatedPayload[] = [];

    ownerSock.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, (p) => ownerEvents.push(p));
    voterSockTab1.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, (p) => voterTab1Events.push(p));
    voterSockTab2.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, (p) => voterTab2Events.push(p));
    nonVoterSock.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, (p) => nonVoterEvents.push(p));
    outsiderSock.on(SOCKET_POLL_EVENTS.RESULTS_UPDATED, (p) => outsiderEvents.push(p));

    // Step 1: Bob votes -> owner + Bob (both tabs) receive update; non-voter Cara and Eve receive NOTHING
    const bobVoteRes = await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${poll.id}/votes`)
      .set('Authorization', `Bearer ${voter.token}`)
      .send({ optionId: poll.options[0].id });
    expect(bobVoteRes.status).toBe(201);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ownerEvents).toHaveLength(1);
    expect(ownerEvents[0]?.totalVotes).toBe(1);
    expect(voterTab1Events).toHaveLength(1);
    expect(voterTab2Events).toHaveLength(1);
    expect(nonVoterEvents).toHaveLength(0);
    expect(outsiderEvents).toHaveLength(0);

    // Step 2: Bob leaves the room via HTTP -> BOTH Tab 1 & Tab 2 are evicted immediately
    const leaveRes = await request(app)
      .delete(`/api/v1/rooms/${roomId}/membership/me`)
      .set('Authorization', `Bearer ${voter.token}`);
    expect(leaveRes.status).toBe(200);

    // Owner votes next -> Owner sees totalVotes=2; evicted Bob tabs & non-voter Cara receive NOTHING
    await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${poll.id}/votes`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ optionId: poll.options[1].id });

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ownerEvents).toHaveLength(2);
    expect(ownerEvents[1]?.totalVotes).toBe(2);
    expect(voterTab1Events).toHaveLength(1);
    expect(voterTab2Events).toHaveLength(1);
    expect(nonVoterEvents).toHaveLength(0);

    // Step 3: Owner closes poll -> non-voter Cara receives final closed results; evicted Bob still excluded
    await request(app)
      .post(`/api/v1/rooms/${roomId}/polls/${poll.id}/close`)
      .set('Authorization', `Bearer ${owner.token}`);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ownerEvents).toHaveLength(3);
    expect(ownerEvents[2]?.status).toBe('closed');
    expect(nonVoterEvents).toHaveLength(1);
    expect(nonVoterEvents[0]?.status).toBe('closed');
    expect(nonVoterEvents[0]?.totalVotes).toBe(2);
    expect(voterTab1Events).toHaveLength(1);
    expect(voterTab2Events).toHaveLength(1);
    expect(outsiderEvents).toHaveLength(0);
  });
});
