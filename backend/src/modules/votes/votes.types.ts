import type { PollStatus } from '../polls/polls.types.js';

export interface VoteEntity {
  id: string;
  pollId: string;
  roomId: string;
  userId: string;
  optionId: string;
  eventSequence: number;
  createdAt: Date;
}

export interface PollOptionMeta {
  id: string;
  text: string;
}

export interface PollMetadataForResults {
  pollId: string;
  roomId: string;
  ownerId: string;
  status: PollStatus;
  eventSequence: number;
  options: PollOptionMeta[];
  updatedAt: Date;
}

export interface PollOptionResultEntity {
  optionId: string;
  text: string;
  votes: number;
}

export interface AuthoritativePollSnapshot {
  pollId: string;
  roomId: string;
  ownerId: string;
  status: PollStatus;
  resultVersion: number;
  totalVotes: number;
  options: PollOptionResultEntity[];
  updatedAt: Date;
}

export interface CastVoteRepoInput {
  pollId: string;
  roomId: string;
  userId: string;
  optionId: string;
  now?: Date;
}

export type CastVoteRepoOutcome =
  | { status: 'poll_not_found' }
  | { status: 'poll_not_active'; currentStatus: 'draft' | 'closed' }
  | { status: 'invalid_option' }
  | { status: 'already_voted' }
  | { status: 'accepted'; vote: VoteEntity; pollMeta: PollMetadataForResults };

export interface VoteRepository {
  castVote(input: CastVoteRepoInput): Promise<CastVoteRepoOutcome>;
  findPollMetadata(roomId: string, pollId: string): Promise<PollMetadataForResults | null>;
  findUserVote(pollId: string, userId: string): Promise<{ optionId: string } | null>;
  findVotedUserIdsForPoll(pollId: string, candidateUserIds: string[]): Promise<Set<string>>;
  buildAuthoritativeSnapshot(
    roomId: string,
    pollId: string,
  ): Promise<AuthoritativePollSnapshot | null>;
}

export interface RedisCachedPollSnapshot {
  pollId: string;
  status: PollStatus;
  watermark: number;
  totalVotes: number;
  countsByOptionId: Record<string, number>;
}

export type ApplyVoteLuaOutcome =
  | { status: 'applied'; snapshot: RedisCachedPollSnapshot }
  | { status: 'already_applied'; snapshot: RedisCachedPollSnapshot }
  | { status: 'needs_rebuild' }
  | { status: 'gap_detected'; watermark: number };

export type ApplyCloseLuaOutcome =
  | { status: 'applied'; snapshot: RedisCachedPollSnapshot }
  | { status: 'already_applied'; snapshot: RedisCachedPollSnapshot }
  | { status: 'needs_rebuild' }
  | { status: 'gap_detected'; watermark: number };

export type InstallRebuiltOutcome =
  | { status: 'rebuilt'; snapshot: RedisCachedPollSnapshot }
  | { status: 'kept_newer'; snapshot: RedisCachedPollSnapshot };

export interface VoteResultsStore {
  getResultsSnapshot(pollId: string): Promise<RedisCachedPollSnapshot | null>;
  applyVoteIfContiguous(input: {
    pollId: string;
    optionId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyVoteLuaOutcome>;
  applyCloseIfContiguous(input: {
    pollId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyCloseLuaOutcome>;
  installRebuiltSnapshot(input: {
    pollId: string;
    status: PollStatus;
    watermark: number;
    totalVotes: number;
    countsByOptionId: Record<string, number>;
    ttlSeconds?: number;
  }): Promise<InstallRebuiltOutcome>;
}

export interface VoteReconciliationJobData {
  roomId: string;
  pollId: string;
  eventSequence: number;
  reason: 'vote_sync_failure' | 'close_verify' | 'stale_read_recovery';
}

export interface VoteReconciliationDispatcher {
  enqueueReconciliation(job: VoteReconciliationJobData): Promise<void>;
}

export interface PollResultsSocketOptionDto {
  optionId: string;
  text: string;
  votes: number;
  percentage: number;
}

export interface PollResultsSocketUpdate {
  pollId: string;
  roomId: string;
  status: PollStatus;
  resultVersion: number;
  totalVotes: number;
  options: PollResultsSocketOptionDto[];
  updatedAt: string;
}

export interface PollRealtimePublisher {
  publishPollResultsUpdated(params: {
    roomId: string;
    pollId: string;
    ownerId: string;
    payload: PollResultsSocketUpdate;
    filterEntitledUserIds?: (candidateUserIds: string[]) => Promise<Set<string>>;
  }): Promise<void>;
}
