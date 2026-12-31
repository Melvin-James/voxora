import type { PollStatus } from '../polls/polls.types.js';
import type { RoomRole } from '../rooms/rooms.types.js';
import type {
  AuthoritativePollSnapshot,
  PollResultsSocketOptionDto,
  PollResultsSocketUpdate,
  VoteEntity,
} from './votes.types.js';

export interface VoteRecordResponseDto {
  id: string;
  pollId: string;
  roomId: string;
  optionId: string;
  createdAt: string;
}

export interface PollOptionResultDto {
  optionId: string;
  text: string;
  votes: number | null;
  percentage: number | null;
}

export interface PollResultsResponseDto {
  pollId: string;
  roomId: string;
  status: PollStatus;
  canViewResults: boolean;
  hasVoted: boolean;
  selectedOptionId: string | null;
  resultVersion: number | null;
  totalVotes: number | null;
  options: PollOptionResultDto[];
  updatedAt: string;
}

export interface CastVoteResponseDto {
  vote: VoteRecordResponseDto;
  results: PollResultsResponseDto;
}

export function computeOptionPercentage(votes: number, totalVotes: number): number {
  if (totalVotes <= 0 || votes <= 0) {
    return 0;
  }
  return Math.round((votes / totalVotes) * 1000) / 10;
}

export function toVoteRecordResponseDto(vote: VoteEntity): VoteRecordResponseDto {
  return {
    id: vote.id,
    pollId: vote.pollId,
    roomId: vote.roomId,
    optionId: vote.optionId,
    createdAt: vote.createdAt.toISOString(),
  };
}

export function canViewerSeeAggregateResults(params: {
  status: PollStatus;
  roomRole: RoomRole;
  userId: string;
  ownerId: string;
  hasVoted: boolean;
}): boolean {
  if (params.status === 'draft') {
    return false;
  }
  if (params.status === 'closed') {
    return true;
  }
  return params.roomRole === 'owner' || params.userId === params.ownerId || params.hasVoted;
}

export function formatResultsForViewer(
  snapshot: AuthoritativePollSnapshot,
  viewer: {
    userId: string;
    roomRole: RoomRole;
    selectedOptionId: string | null;
  },
): PollResultsResponseDto {
  const hasVoted = viewer.selectedOptionId !== null;
  const visible = canViewerSeeAggregateResults({
    status: snapshot.status,
    roomRole: viewer.roomRole,
    userId: viewer.userId,
    ownerId: snapshot.ownerId,
    hasVoted,
  });

  if (!visible) {
    return {
      pollId: snapshot.pollId,
      roomId: snapshot.roomId,
      status: snapshot.status,
      canViewResults: false,
      hasVoted: false,
      selectedOptionId: null,
      resultVersion: null,
      totalVotes: null,
      options: snapshot.options.map((opt) => ({
        optionId: opt.optionId,
        text: opt.text,
        votes: null,
        percentage: null,
      })),
      updatedAt: snapshot.updatedAt.toISOString(),
    };
  }

  return {
    pollId: snapshot.pollId,
    roomId: snapshot.roomId,
    status: snapshot.status,
    canViewResults: true,
    hasVoted,
    selectedOptionId: viewer.selectedOptionId,
    resultVersion: snapshot.resultVersion,
    totalVotes: snapshot.totalVotes,
    options: snapshot.options.map((opt) => ({
      optionId: opt.optionId,
      text: opt.text,
      votes: opt.votes,
      percentage: computeOptionPercentage(opt.votes, snapshot.totalVotes),
    })),
    updatedAt: snapshot.updatedAt.toISOString(),
  };
}

export function toPollResultsSocketUpdate(
  snapshot: AuthoritativePollSnapshot,
): PollResultsSocketUpdate {
  const options: PollResultsSocketOptionDto[] = snapshot.options.map((opt) => ({
    optionId: opt.optionId,
    text: opt.text,
    votes: opt.votes,
    percentage: computeOptionPercentage(opt.votes, snapshot.totalVotes),
  }));

  return {
    pollId: snapshot.pollId,
    roomId: snapshot.roomId,
    status: snapshot.status,
    resultVersion: snapshot.resultVersion,
    totalVotes: snapshot.totalVotes,
    options,
    updatedAt: snapshot.updatedAt.toISOString(),
  };
}
