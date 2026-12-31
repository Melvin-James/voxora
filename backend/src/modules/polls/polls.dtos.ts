import type { PollEntity, PollStatus } from './polls.types.js';

export interface PollOptionResponseDto {
  id: string;
  text: string;
}

export interface PollCreatorResponseDto {
  id: string;
  displayName: string;
}

export interface PollResponseDto {
  id: string;
  roomId: string;
  question: string;
  options: PollOptionResponseDto[];
  status: PollStatus;
  createdBy: PollCreatorResponseDto;
  publishedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PollPaginationDto {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface ListRoomPollsResponseDto {
  polls: PollResponseDto[];
  pagination: PollPaginationDto;
}

export function toPollResponseDto(poll: PollEntity): PollResponseDto {
  return {
    id: poll.id,
    roomId: poll.roomId,
    question: poll.question,
    options: poll.options.map((option) => ({
      id: option.id,
      text: option.text,
    })),
    status: poll.status,
    createdBy: {
      id: poll.createdBy.id,
      displayName: poll.createdBy.displayName,
    },
    publishedAt: poll.publishedAt ? poll.publishedAt.toISOString() : null,
    closedAt: poll.closedAt ? poll.closedAt.toISOString() : null,
    createdAt: poll.createdAt.toISOString(),
    updatedAt: poll.updatedAt.toISOString(),
  };
}
