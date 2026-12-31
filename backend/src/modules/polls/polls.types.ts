export const POLL_STATUSES = ['draft', 'active', 'closed'] as const;

export type PollStatus = (typeof POLL_STATUSES)[number];

export interface PollOptionEntity {
  id: string;
  text: string;
}

export interface PollCreatorEntity {
  id: string;
  displayName: string;
}

export interface PollEntity {
  id: string;
  roomId: string;
  createdBy: PollCreatorEntity;
  question: string;
  options: PollOptionEntity[];
  status: PollStatus;
  eventSequence: number;
  publishedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PollCursor {
  createdAtMs: number;
  id: string;
}

export interface CreateDraftPollInput {
  roomId: string;
  createdById: string;
  createdByDisplayName: string;
  question: string;
  optionTexts: string[];
  now?: Date;
}

export interface ListRoomPollsInput {
  roomId: string;
  status?: PollStatus;
  limit: number;
  cursor?: PollCursor;
}

export interface ListRoomPollsResult {
  polls: PollEntity[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface DraftPollOptionPatch {
  id?: string;
  text: string;
}

export interface UpdateDraftPollInput {
  roomId: string;
  pollId: string;
  question?: string;
  options?: DraftPollOptionPatch[];
  now?: Date;
}

export type UpdateDraftPollOutcome =
  | { status: 'not_found' }
  | { status: 'not_draft'; currentStatus: PollStatus }
  | { status: 'invalid_option_ids'; invalidOptionIds: string[] }
  | { status: 'updated'; poll: PollEntity };

export type PublishPollOutcome =
  | { status: 'not_found' }
  | { status: 'invalid_transition'; currentStatus: PollStatus }
  | { status: 'insufficient_options' }
  | { status: 'updated'; poll: PollEntity };

export type ClosePollOutcome =
  | { status: 'not_found' }
  | { status: 'invalid_transition'; currentStatus: PollStatus }
  | { status: 'updated'; poll: PollEntity };

export interface PollRepository {
  createDraftPoll(input: CreateDraftPollInput): Promise<PollEntity>;
  findPollById(roomId: string, pollId: string): Promise<PollEntity | null>;
  listRoomPolls(input: ListRoomPollsInput): Promise<ListRoomPollsResult>;
  updateDraftPoll(input: UpdateDraftPollInput): Promise<UpdateDraftPollOutcome>;
  publishPoll(roomId: string, pollId: string, now?: Date): Promise<PublishPollOutcome>;
  closePoll(roomId: string, pollId: string, now?: Date): Promise<ClosePollOutcome>;
}
