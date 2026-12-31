import type { Queue } from 'bullmq';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { PollModel } from '../../src/modules/polls/models/poll.model.js';
import {
  buildReconciliationJobId,
  BullMQVoteReconciliationDispatcher,
  VOTE_RECONCILIATION_JOB_NAME,
} from '../../src/modules/votes/jobs/voteReconciliation.job.js';
import { VoteModel } from '../../src/modules/votes/models/vote.model.js';
import {
  computeOptionPercentage,
  formatResultsForViewer,
} from '../../src/modules/votes/votes.dtos.js';
import type { AuthoritativePollSnapshot } from '../../src/modules/votes/votes.types.js';
import {
  castVoteBodySchema,
  votePollItemParamsSchema,
} from '../../src/modules/votes/votes.validators.js';

describe('Vote Validation, Model Schema, Visibility & Dispatcher Unit Tests', () => {
  it('validates strict params and normalizes optionId while rejecting malformed or extra fields', () => {
    const roomId = new mongoose.Types.ObjectId().toString();
    const pollId = new mongoose.Types.ObjectId().toString();
    const optionId = new mongoose.Types.ObjectId().toString();

    expect(votePollItemParamsSchema.parse({ roomId, pollId })).toEqual({ roomId, pollId });
    expect(() => votePollItemParamsSchema.parse({ roomId: 'bad', pollId })).toThrow(/Invalid room/);
    expect(() => votePollItemParamsSchema.parse({ roomId, pollId: 'bad' })).toThrow(/Invalid poll/);

    expect(castVoteBodySchema.parse({ optionId: ` ${optionId.toUpperCase()} ` })).toEqual({
      optionId,
    });
    expect(() => castVoteBodySchema.parse({ optionId: 'not-an-id' })).toThrow(/Invalid option ID/);
    expect(() => castVoteBodySchema.parse({ optionId, userId: roomId })).toThrow();
  });

  it('configures VoteModel and PollModel eventSequence schemas and indexes correctly', () => {
    expect(VoteModel.collection.name).toBe('votes');
    const voteIndexes = VoteModel.schema.indexes();

    const uniqueUserPollIndex = voteIndexes.find(
      ([fields]) => fields.pollId === 1 && fields.userId === 1,
    );
    expect(uniqueUserPollIndex?.[1]?.unique).toBe(true);

    const sequenceAggregationIndex = voteIndexes.find(
      ([fields]) => fields.pollId === 1 && fields.eventSequence === 1 && fields.optionId === 1,
    );
    expect(sequenceAggregationIndex).toBeDefined();

    const eventSeqPath = PollModel.schema.path('eventSequence') as {
      options?: { required?: boolean; default?: number; min?: number };
    };
    expect(eventSeqPath.options?.required).toBe(true);
    expect(eventSeqPath.options?.default).toBe(0);
    expect(eventSeqPath.options?.min).toBe(0);
  });

  it('enforces approved result visibility policy and computes zero-safe percentages', () => {
    expect(computeOptionPercentage(0, 0)).toBe(0);
    expect(computeOptionPercentage(1, 3)).toBe(33.3);
    expect(computeOptionPercentage(2, 3)).toBe(66.7);

    const snapshot: AuthoritativePollSnapshot = {
      pollId: 'poll-1',
      roomId: 'room-1',
      ownerId: 'owner-1',
      status: 'active',
      resultVersion: 4,
      totalVotes: 3,
      options: [
        { optionId: 'opt-1', text: 'Option 1', votes: 2 },
        { optionId: 'opt-2', text: 'Option 2', votes: 1 },
        { optionId: 'opt-3', text: 'Option 3', votes: 0 },
      ],
      updatedAt: new Date('2026-12-31T14:00:00.000Z'),
    };

    // Active non-owner non-voter: zero counts or versions leaked
    const hiddenMemberDto = formatResultsForViewer(snapshot, {
      userId: 'member-1',
      roomRole: 'member',
      selectedOptionId: null,
    });
    expect(hiddenMemberDto.canViewResults).toBe(false);
    expect(hiddenMemberDto.hasVoted).toBe(false);
    expect(hiddenMemberDto.resultVersion).toBeNull();
    expect(hiddenMemberDto.totalVotes).toBeNull();
    expect(hiddenMemberDto.options.every((o) => o.votes === null && o.percentage === null)).toBe(
      true,
    );

    // Active owner before voting: sees live aggregate counts including zero-vote option
    const ownerPreVoteDto = formatResultsForViewer(snapshot, {
      userId: 'owner-1',
      roomRole: 'owner',
      selectedOptionId: null,
    });
    expect(ownerPreVoteDto.canViewResults).toBe(true);
    expect(ownerPreVoteDto.hasVoted).toBe(false);
    expect(ownerPreVoteDto.resultVersion).toBe(4);
    expect(ownerPreVoteDto.totalVotes).toBe(3);
    expect(ownerPreVoteDto.options).toEqual([
      { optionId: 'opt-1', text: 'Option 1', votes: 2, percentage: 66.7 },
      { optionId: 'opt-2', text: 'Option 2', votes: 1, percentage: 33.3 },
      { optionId: 'opt-3', text: 'Option 3', votes: 0, percentage: 0 },
    ]);

    // Active member after voting: sees live counts + selectedOptionId
    const votedMemberDto = formatResultsForViewer(snapshot, {
      userId: 'member-1',
      roomRole: 'member',
      selectedOptionId: 'opt-2',
    });
    expect(votedMemberDto.canViewResults).toBe(true);
    expect(votedMemberDto.hasVoted).toBe(true);
    expect(votedMemberDto.selectedOptionId).toBe('opt-2');

    // Closed poll: non-voter sees final results
    const closedNonVoterDto = formatResultsForViewer(
      { ...snapshot, status: 'closed' },
      { userId: 'member-2', roomRole: 'member', selectedOptionId: null },
    );
    expect(closedNonVoterDto.canViewResults).toBe(true);
    expect(closedNonVoterDto.hasVoted).toBe(false);
    expect(closedNonVoterDto.totalVotes).toBe(3);

    // Draft poll: nobody sees aggregate results
    const draftOwnerDto = formatResultsForViewer(
      { ...snapshot, status: 'draft', resultVersion: 0, totalVotes: 0 },
      { userId: 'owner-1', roomRole: 'owner', selectedOptionId: null },
    );
    expect(draftOwnerDto.canViewResults).toBe(false);
    expect(draftOwnerDto.totalVotes).toBeNull();
  });

  it('dispatches deterministic bounded BullMQ reconciliation jobs cleanly', async () => {
    const addMock = vi.fn().mockResolvedValue({ id: 'ok' });
    const fakeQueue = { add: addMock } as unknown as Queue;
    const dispatcher = new BullMQVoteReconciliationDispatcher(fakeQueue as never);

    await dispatcher.enqueueReconciliation({
      roomId: 'room-1',
      pollId: 'poll-1',
      eventSequence: 7,
      reason: 'vote_sync_failure',
    });

    expect(buildReconciliationJobId('poll-1', 7)).toBe('reconcile-poll-1-7');
    expect(addMock).toHaveBeenCalledWith(
      VOTE_RECONCILIATION_JOB_NAME,
      {
        roomId: 'room-1',
        pollId: 'poll-1',
        eventSequence: 7,
        reason: 'vote_sync_failure',
      },
      expect.objectContaining({
        jobId: 'reconcile-poll-1-7',
        attempts: 5,
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
      }),
    );
  });
});
