import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import type { RoomMembershipReader, RoomRole } from '../../rooms/rooms.types.js';
import {
  toPollResponseDto,
  type ListRoomPollsResponseDto,
  type PollResponseDto,
} from '../polls.dtos.js';
import type { PollEntity, PollRepository } from '../polls.types.js';
import type {
  CreatePollRequestDto,
  EditPollRequestDto,
  ListRoomPollsQueryDto,
} from '../polls.validators.js';

export interface PollServiceDeps {
  pollRepository: PollRepository;
  roomMembershipReader: RoomMembershipReader;
  logger: AppLogger;
  nowFn?: () => Date;
  onPollPublished?: (poll: PollEntity) => Promise<void> | void;
  onPollClosed?: (poll: PollEntity) => Promise<void> | void;
}

export class PollService {
  private readonly pollRepository: PollRepository;
  private readonly roomMembershipReader: RoomMembershipReader;
  private readonly logger: AppLogger;
  private readonly nowFn: () => Date;
  private readonly onPollPublished?: (poll: PollEntity) => Promise<void> | void;
  private readonly onPollClosed?: (poll: PollEntity) => Promise<void> | void;

  constructor(deps: PollServiceDeps) {
    this.pollRepository = deps.pollRepository;
    this.roomMembershipReader = deps.roomMembershipReader;
    this.logger = deps.logger;
    this.nowFn = deps.nowFn ?? (() => new Date());
    this.onPollPublished = deps.onPollPublished;
    this.onPollClosed = deps.onPollClosed;
  }

  private async requireRoomRole(roomId: string, userId: string): Promise<RoomRole> {
    const role = await this.roomMembershipReader.findMembershipRole(roomId, userId);
    if (!role) {
      throw new ForbiddenError(
        'You do not have access to this room',
        ERROR_CODES.ROOM_ACCESS_DENIED,
      );
    }
    return role;
  }

  private async requireRoomOwner(roomId: string, userId: string): Promise<void> {
    const role = await this.requireRoomRole(roomId, userId);
    if (role !== 'owner') {
      throw new ForbiddenError('Only the room owner can manage polls', ERROR_CODES.FORBIDDEN);
    }
  }

  public async createPoll(
    user: AuthenticatedUser,
    roomId: string,
    input: CreatePollRequestDto,
  ): Promise<PollResponseDto> {
    await this.requireRoomOwner(roomId, user.userId);

    const poll = await this.pollRepository.createDraftPoll({
      roomId,
      createdById: user.userId,
      createdByDisplayName: user.displayName,
      question: input.question,
      optionTexts: input.options,
      now: this.nowFn(),
    });

    this.logger.info({ userId: user.userId, roomId, pollId: poll.id }, 'Draft poll created');

    return toPollResponseDto(poll);
  }

  public async listRoomPolls(
    user: AuthenticatedUser,
    roomId: string,
    query: ListRoomPollsQueryDto,
  ): Promise<ListRoomPollsResponseDto> {
    await this.requireRoomRole(roomId, user.userId);

    const result = await this.pollRepository.listRoomPolls({
      roomId,
      limit: query.limit,
      ...(query.status ? { status: query.status } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });

    return {
      polls: result.polls.map(toPollResponseDto),
      pagination: {
        limit: query.limit,
        hasMore: result.hasMore,
        nextCursor: result.nextCursor,
      },
    };
  }

  public async getPollDetails(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
  ): Promise<PollResponseDto> {
    await this.requireRoomRole(roomId, user.userId);

    const poll = await this.pollRepository.findPollById(roomId, pollId);
    if (!poll) {
      throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
    }

    return toPollResponseDto(poll);
  }

  public async updateDraftPoll(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
    input: EditPollRequestDto,
  ): Promise<PollResponseDto> {
    await this.requireRoomOwner(roomId, user.userId);

    const outcome = await this.pollRepository.updateDraftPoll({
      roomId,
      pollId,
      ...(input.question !== undefined ? { question: input.question } : {}),
      ...(input.options !== undefined ? { options: input.options } : {}),
      now: this.nowFn(),
    });

    switch (outcome.status) {
      case 'not_found':
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      case 'not_draft':
        throw new ConflictError(
          outcome.currentStatus === 'active'
            ? 'Active polls cannot be edited'
            : 'Closed polls cannot be edited',
          ERROR_CODES.POLL_NOT_EDITABLE,
          { currentStatus: outcome.currentStatus },
        );
      case 'invalid_option_ids':
        throw new ValidationError(
          'Submitted option IDs must match existing options on this draft poll',
          outcome.invalidOptionIds.map((id) => ({
            location: 'body' as const,
            path: 'options',
            message: `Unknown option ID: ${id}`,
          })),
        );
      case 'updated':
        this.logger.info(
          { userId: user.userId, roomId, pollId: outcome.poll.id },
          'Draft poll updated',
        );
        return toPollResponseDto(outcome.poll);
    }
  }

  public async publishPoll(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
  ): Promise<PollResponseDto> {
    await this.requireRoomOwner(roomId, user.userId);

    const outcome = await this.pollRepository.publishPoll(roomId, pollId, this.nowFn());

    switch (outcome.status) {
      case 'not_found':
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      case 'insufficient_options':
        throw new BadRequestError(
          'Poll must have at least 2 options before publishing',
          undefined,
          ERROR_CODES.VALIDATION_ERROR,
        );
      case 'invalid_transition':
        throw new ConflictError(
          outcome.currentStatus === 'active'
            ? 'Poll is already active'
            : 'Closed polls cannot be published',
          ERROR_CODES.POLL_INVALID_TRANSITION,
          { currentStatus: outcome.currentStatus },
        );
      case 'updated':
        this.logger.info(
          {
            userId: user.userId,
            roomId,
            pollId: outcome.poll.id,
            eventSequence: outcome.poll.eventSequence,
          },
          'Poll published',
        );
        if (this.onPollPublished) {
          try {
            await this.onPollPublished(outcome.poll);
          } catch (error) {
            this.logger.warn(
              { roomId, pollId: outcome.poll.id, err: error },
              'Post-publish hook failed safely',
            );
          }
        }
        return toPollResponseDto(outcome.poll);
    }
  }

  public async closePoll(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
  ): Promise<PollResponseDto> {
    await this.requireRoomOwner(roomId, user.userId);

    const outcome = await this.pollRepository.closePoll(roomId, pollId, this.nowFn());

    switch (outcome.status) {
      case 'not_found':
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      case 'invalid_transition':
        throw new ConflictError(
          outcome.currentStatus === 'closed'
            ? 'Poll is already closed'
            : 'Only active polls can be closed',
          ERROR_CODES.POLL_INVALID_TRANSITION,
          { currentStatus: outcome.currentStatus },
        );
      case 'updated':
        this.logger.info(
          {
            userId: user.userId,
            roomId,
            pollId: outcome.poll.id,
            eventSequence: outcome.poll.eventSequence,
          },
          'Poll closed',
        );
        if (this.onPollClosed) {
          try {
            await this.onPollClosed(outcome.poll);
          } catch (error) {
            this.logger.warn(
              { roomId, pollId: outcome.poll.id, err: error },
              'Post-close hook failed safely',
            );
          }
        }
        return toPollResponseDto(outcome.poll);
    }
  }
}
