import mongoose from 'mongoose';
import type { PollEntity } from '../../polls/polls.types.js';
import type { InMemoryPollRepository } from '../../polls/repositories/inMemoryPoll.repository.js';
import type {
  AuthoritativePollSnapshot,
  CastVoteRepoInput,
  CastVoteRepoOutcome,
  PollMetadataForResults,
  PollOptionResultEntity,
  VoteEntity,
  VoteRepository,
} from '../votes.types.js';

function voteKey(pollId: string, userId: string): string {
  return `${pollId}:${userId}`;
}

function toPollMeta(poll: PollEntity): PollMetadataForResults {
  return {
    pollId: poll.id,
    roomId: poll.roomId,
    ownerId: poll.createdBy.id,
    status: poll.status,
    eventSequence: poll.eventSequence,
    options: poll.options.map((opt) => ({ id: opt.id, text: opt.text })),
    updatedAt: new Date(poll.updatedAt.getTime()),
  };
}

function cloneVote(vote: VoteEntity): VoteEntity {
  return {
    ...vote,
    createdAt: new Date(vote.createdAt.getTime()),
  };
}

export class InMemoryVoteRepository implements VoteRepository {
  private readonly votes = new Map<string, VoteEntity>();

  // Test-only hooks for simulating races cleanly without relying on wall-clock sleeps.
  public beforeCastVoteTransaction?: (pollId: string, userId: string) => Promise<void> | void;
  public beforeBuildSnapshot?: (pollId: string) => Promise<void> | void;

  constructor(private readonly pollRepository: InMemoryPollRepository) {}

  public clear(): void {
    this.votes.clear();
    this.beforeCastVoteTransaction = undefined;
    this.beforeBuildSnapshot = undefined;
  }

  public getVoteCountForPoll(pollId: string): number {
    let count = 0;
    for (const vote of this.votes.values()) {
      if (vote.pollId === pollId) {
        count += 1;
      }
    }
    return count;
  }

  public async findPollMetadata(
    roomId: string,
    pollId: string,
  ): Promise<PollMetadataForResults | null> {
    const poll = this.pollRepository.getPollSnapshotSync(roomId, pollId);
    return poll ? toPollMeta(poll) : null;
  }

  public async findUserVote(pollId: string, userId: string): Promise<{ optionId: string } | null> {
    const vote = this.votes.get(voteKey(pollId, userId));
    return vote ? { optionId: vote.optionId } : null;
  }

  public async findVotedUserIdsForPoll(
    pollId: string,
    candidateUserIds: string[],
  ): Promise<Set<string>> {
    const voted = new Set<string>();
    for (const userId of candidateUserIds) {
      if (this.votes.has(voteKey(pollId, userId))) {
        voted.add(userId);
      }
    }
    return voted;
  }

  public async castVote(input: CastVoteRepoInput): Promise<CastVoteRepoOutcome> {
    if (this.beforeCastVoteTransaction) {
      await this.beforeCastVoteTransaction(input.pollId, input.userId);
    }

    return this.pollRepository.runWithPollLock(input.pollId, () => {
      const poll = this.pollRepository.getPollSnapshotSync(input.roomId, input.pollId);
      if (!poll) {
        return { status: 'poll_not_found' };
      }

      if (poll.status !== 'active') {
        return { status: 'poll_not_active', currentStatus: poll.status };
      }

      if (!poll.options.some((opt) => opt.id === input.optionId)) {
        return { status: 'invalid_option' };
      }

      const key = voteKey(input.pollId, input.userId);
      if (this.votes.has(key)) {
        return { status: 'already_voted' };
      }

      const now = input.now ?? new Date();
      const nextPoll: PollEntity = {
        ...poll,
        eventSequence: poll.eventSequence + 1,
        updatedAt: now,
      };
      this.pollRepository.updatePollInLockSync(nextPoll);

      const createdVote: VoteEntity = {
        id: new mongoose.Types.ObjectId().toString(),
        pollId: input.pollId,
        roomId: input.roomId,
        userId: input.userId,
        optionId: input.optionId,
        eventSequence: nextPoll.eventSequence,
        createdAt: now,
      };
      this.votes.set(key, createdVote);

      return {
        status: 'accepted',
        vote: cloneVote(createdVote),
        pollMeta: toPollMeta(nextPoll),
      };
    });
  }

  public async buildAuthoritativeSnapshot(
    roomId: string,
    pollId: string,
  ): Promise<AuthoritativePollSnapshot | null> {
    if (this.beforeBuildSnapshot) {
      await this.beforeBuildSnapshot(pollId);
    }

    return this.pollRepository.runWithPollLock(pollId, () => {
      const poll = this.pollRepository.getPollSnapshotSync(roomId, pollId);
      if (!poll) {
        return null;
      }

      const counts = new Map<string, number>();
      for (const vote of this.votes.values()) {
        if (vote.pollId === pollId && vote.eventSequence <= poll.eventSequence) {
          counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
        }
      }

      let totalVotes = 0;
      const options: PollOptionResultEntity[] = poll.options.map((opt) => {
        const count = counts.get(opt.id) ?? 0;
        totalVotes += count;
        return {
          optionId: opt.id,
          text: opt.text,
          votes: count,
        };
      });

      return {
        pollId: poll.id,
        roomId: poll.roomId,
        ownerId: poll.createdBy.id,
        status: poll.status,
        resultVersion: poll.eventSequence,
        totalVotes,
        options,
        updatedAt: new Date(poll.updatedAt.getTime()),
      };
    });
  }
}
