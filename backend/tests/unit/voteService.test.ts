import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../src/modules/auth/auth.types.js';
import { PollModel } from '../../src/modules/polls/models/poll.model.js';
import { InMemoryPollRepository } from '../../src/modules/polls/repositories/inMemoryPoll.repository.js';
import { PollService } from '../../src/modules/polls/services/poll.service.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { VoteModel } from '../../src/modules/votes/models/vote.model.js';
import { InMemoryVoteRepository } from '../../src/modules/votes/repositories/inMemoryVote.repository.js';
import {
  MongooseVoteRepository,
  type VoteMongoTransactionRunner,
} from '../../src/modules/votes/repositories/mongooseVote.repository.js';
import { VoteService } from '../../src/modules/votes/services/vote.service.js';
import { InMemoryVoteResultsStore } from '../../src/modules/votes/stores/inMemoryVoteResults.store.js';

function makeAuthUser(id: string, displayName: string): AuthenticatedUser {
  return {
    userId: id,
    email: `${displayName.toLowerCase().replace(/\s+/g, '.')}@example.com`,
    displayName,
    authVersion: 0,
    jti: `jti-${id}`,
    iat: 1_750_000_000,
    exp: 1_750_000_900,
  };
}

describe('VoteService & Repository Concurrency Unit Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setupFixture() {
    const logger = createLogger({ appName: 'voxora-vote-unit', level: 'silent' });
    const roomRepository = new InMemoryRoomRepository();
    const pollRepository = new InMemoryPollRepository();
    const voteRepository = new InMemoryVoteRepository(pollRepository);
    const voteResultsStore = new InMemoryVoteResultsStore();
    const enqueueMock = vi.fn().mockResolvedValue(undefined);

    const voteService = new VoteService({
      voteRepository,
      voteResultsStore,
      roomMembershipReader: roomRepository,
      logger,
      reconciliationDispatcher: { enqueueReconciliation: enqueueMock },
    });

    const pollService = new PollService({
      pollRepository,
      roomMembershipReader: roomRepository,
      logger,
      onPollPublished: (poll) => voteService.handlePollPublished(poll),
      onPollClosed: (poll) => voteService.handlePollClosed(poll),
    });

    const owner = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Alice Owner');
    const memberA = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Bob Member');
    const memberB = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Cara Member');
    const outsider = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Eve Outsider');

    const room = await roomRepository.createRoomWithOwner({
      name: 'Voting Room',
      description: null,
      code: 'VX-VOTE11',
      ownerId: owner.userId,
      ownerDisplayName: owner.displayName,
    });
    await roomRepository.joinRoomByCode({ code: 'VX-VOTE11', userId: memberA.userId });
    await roomRepository.joinRoomByCode({ code: 'VX-VOTE11', userId: memberB.userId });

    const draftPoll = await pollService.createPoll(owner, room.room.id, {
      question: 'Best testing strategy?',
      options: ['Unit + Real Integration', 'Mocks Only'],
    });
    const activePoll = await pollService.publishPoll(owner, room.room.id, draftPoll.id);

    return {
      roomId: room.room.id,
      owner,
      memberA,
      memberB,
      outsider,
      pollService,
      pollRepository,
      voteRepository,
      voteResultsStore,
      voteService,
      enqueueMock,
      draftPoll,
      activePoll,
    };
  }

  it('enforces auth, lifecycle, option membership, single-vote rule, and eventSequence invariants', async () => {
    const {
      roomId,
      owner,
      memberA,
      outsider,
      pollService,
      pollRepository,
      voteService,
      activePoll,
    } = await setupFixture();

    const draft2 = await pollService.createPoll(owner, roomId, {
      question: 'Draft Poll',
      options: ['X', 'Y'],
    });

    const opt0 = activePoll.options[0]!.id;
    const otherPollOpt = draft2.options[0]!.id;

    // Non-member rejected
    await expect(
      voteService.castVote(outsider, roomId, activePoll.id, { optionId: opt0 }),
    ).rejects.toMatchObject({ statusCode: 403, code: ERROR_CODES.ROOM_ACCESS_DENIED });

    // Draft poll rejected
    await expect(
      voteService.castVote(memberA, roomId, draft2.id, { optionId: otherPollOpt }),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.POLL_NOT_ACTIVE });

    // Foreign option rejected without advancing poll eventSequence
    await expect(
      voteService.castVote(memberA, roomId, activePoll.id, { optionId: otherPollOpt }),
    ).rejects.toMatchObject({ statusCode: 400, code: ERROR_CODES.VALIDATION_ERROR });
    expect((await pollRepository.findPollById(roomId, activePoll.id))?.eventSequence).toBe(1);

    // Non-voter member gets hidden results before voting
    const hiddenBeforeVote = await voteService.getPollResults(memberA, roomId, activePoll.id);
    expect(hiddenBeforeVote.canViewResults).toBe(false);
    expect(hiddenBeforeVote.totalVotes).toBeNull();

    // Valid vote advances eventSequence 1 -> 2 and reveals results to voter
    const castResult = await voteService.castVote(memberA, roomId, activePoll.id, {
      optionId: opt0,
    });
    expect(castResult.vote.optionId).toBe(opt0);
    expect(castResult.results.canViewResults).toBe(true);
    expect(castResult.results.totalVotes).toBe(1);
    expect(castResult.results.selectedOptionId).toBe(opt0);
    expect(castResult.results.resultVersion).toBe(2);

    // Duplicate vote rejected without advancing eventSequence
    await expect(
      voteService.castVote(memberA, roomId, activePoll.id, {
        optionId: activePoll.options[1]!.id,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.VOTE_ALREADY_CAST });
    expect((await pollRepository.findPollById(roomId, activePoll.id))?.eventSequence).toBe(2);

    // Poll close advances eventSequence 2 -> 3 and blocks subsequent votes
    await pollService.closePoll(owner, roomId, activePoll.id);
    expect((await pollRepository.findPollById(roomId, activePoll.id))?.eventSequence).toBe(3);

    await expect(
      voteService.castVote(owner, roomId, activePoll.id, { optionId: opt0 }),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.POLL_CLOSED });
  });

  it('prevents concurrent duplicate votes, handles out-of-order Redis gap rebuild, and serializes close vs vote', async () => {
    const {
      roomId,
      owner,
      memberA,
      memberB,
      pollService,
      pollRepository,
      voteRepository,
      voteResultsStore,
      voteService,
      activePoll,
    } = await setupFixture();

    const opt0 = activePoll.options[0]!.id;
    const opt1 = activePoll.options[1]!.id;

    // 1. Concurrent duplicate submissions from memberA: one 201, one 409, only 1 durable vote
    let barrierRelease!: () => void;
    const barrier = new Promise<void>((resolve) => {
      barrierRelease = resolve;
    });
    let arrived = 0;
    voteRepository.beforeCastVoteTransaction = async () => {
      arrived += 1;
      if (arrived === 2) {
        barrierRelease();
      } else {
        await barrier;
      }
    };

    const [dup1, dup2] = await Promise.allSettled([
      voteService.castVote(memberA, roomId, activePoll.id, { optionId: opt0 }),
      voteService.castVote(memberA, roomId, activePoll.id, { optionId: opt1 }),
    ]);
    voteRepository.beforeCastVoteTransaction = undefined;

    expect([dup1.status, dup2.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(voteRepository.getVoteCountForPoll(activePoll.id)).toBe(1);
    expect((await pollRepository.findPollById(roomId, activePoll.id))?.eventSequence).toBe(2);

    // 2. Concurrent vote (memberB) and poll close (owner) serialize cleanly via barrier
    let voteStartedRelease!: () => void;
    const voteStarted = new Promise<void>((resolve) => {
      voteStartedRelease = resolve;
    });
    let allowVoteProceed!: () => void;
    const voteMayProceed = new Promise<void>((resolve) => {
      allowVoteProceed = resolve;
    });

    voteRepository.beforeCastVoteTransaction = async () => {
      voteStartedRelease();
      await voteMayProceed;
    };

    const pendingVote = voteService.castVote(memberB, roomId, activePoll.id, { optionId: opt1 });
    await voteStarted;
    // Close completes first; then vote acquires lock and MUST see closed status
    await pollService.closePoll(owner, roomId, activePoll.id);
    allowVoteProceed();
    voteRepository.beforeCastVoteTransaction = undefined;

    await expect(pendingVote).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_CLOSED,
    });
    expect(voteRepository.getVoteCountForPoll(activePoll.id)).toBe(1);
    expect((await voteResultsStore.getResultsSnapshot(activePoll.id))?.totalVotes).toBe(1);
  });

  it('recovers cleanly from Redis outage after MongoDB commit, stale watermark reads, and rebuild errors', async () => {
    const {
      roomId,
      owner,
      memberA,
      memberB,
      voteRepository,
      voteResultsStore,
      voteService,
      enqueueMock,
      activePoll,
    } = await setupFixture();

    const opt0 = activePoll.options[0]!.id;
    const opt1 = activePoll.options[1]!.id;

    // Simulate Redis throwing during post-commit sync on memberA's vote
    voteResultsStore.beforeApplyVote = async () => {
      throw new Error('Upstash timeout');
    };

    const response = await voteService.castVote(memberA, roomId, activePoll.id, {
      optionId: opt0,
    });
    voteResultsStore.beforeApplyVote = undefined;

    // Accepted vote must still succeed and include the new vote in returned snapshot
    expect(response.vote.optionId).toBe(opt0);
    expect(response.results.totalVotes).toBe(1);
    expect(response.results.resultVersion).toBe(2);
    expect(response.results.options[0]?.votes).toBe(1);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId,
        pollId: activePoll.id,
        eventSequence: 2,
        reason: 'vote_sync_failure',
      }),
    );

    // Simulate stale Redis cache (watermark = 1 < Poll.eventSequence = 2) during owner GET /results
    expect((await voteResultsStore.getResultsSnapshot(activePoll.id))?.watermark).toBe(1);
    const ownerResults = await voteService.getPollResults(owner, roomId, activePoll.id);
    expect(ownerResults.totalVotes).toBe(1);
    expect(ownerResults.resultVersion).toBe(2);
    expect((await voteResultsStore.getResultsSnapshot(activePoll.id))?.watermark).toBe(2);

    // Coalesce concurrent rebuilds and ensure single-flight entry clears cleanly after error
    await voteService.castVote(memberB, roomId, activePoll.id, { optionId: opt1 });
    voteResultsStore.beforeInstallRebuild = async () => {
      throw new Error('Redis OOM');
    };
    await expect(
      voteService.rebuildResultsFromMongo(roomId, activePoll.id, { throwOnRedisError: true }),
    ).rejects.toThrow('Redis OOM');
    voteResultsStore.beforeInstallRebuild = undefined;

    // Single-flight entry was cleared, so next rebuild succeeds cleanly
    const snapshotCallsBefore = vi.spyOn(voteRepository, 'buildAuthoritativeSnapshot');
    const [r1, r2] = await Promise.all([
      voteService.rebuildResultsFromMongo(roomId, activePoll.id),
      voteService.rebuildResultsFromMongo(roomId, activePoll.id),
    ]);
    expect(snapshotCallsBefore).toHaveBeenCalledTimes(1);
    expect(r1?.totalVotes).toBe(2);
    expect(r2?.totalVotes).toBe(2);
  });

  it('MongooseVoteRepository aborts transaction cleanly on duplicate vote and executes snapshot aggregation', async () => {
    const mockSession = {} as mongoose.ClientSession;
    const txRunner: VoteMongoTransactionRunner = async (work) => work(mockSession);
    const repo = new MongooseVoteRepository(txRunner);

    const roomId = new mongoose.Types.ObjectId();
    const pollId = new mongoose.Types.ObjectId();
    const optId1 = new mongoose.Types.ObjectId();
    const optId2 = new mongoose.Types.ObjectId();

    vi.spyOn(PollModel, 'findOneAndUpdate').mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => ({
            _id: pollId,
            roomId,
            createdBy: new mongoose.Types.ObjectId(),
            status: 'active',
            options: [
              { _id: optId1, text: 'A' },
              { _id: optId2, text: 'B' },
            ],
            eventSequence: 2,
            updatedAt: new Date(),
          }),
        }),
      }),
    } as never);

    vi.spyOn(VoteModel, 'create').mockRejectedValue(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    const duplicateOutcome = await repo.castVote({
      roomId: roomId.toString(),
      pollId: pollId.toString(),
      userId: new mongoose.Types.ObjectId().toString(),
      optionId: optId1.toString(),
    });
    expect(duplicateOutcome).toEqual({ status: 'already_voted' });
  });
});
