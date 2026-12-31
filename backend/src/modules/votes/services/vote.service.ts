import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import type { PollEntity } from '../../polls/polls.types.js';
import type { RoomMembershipReader, RoomRole } from '../../rooms/rooms.types.js';
import {
  ACTIVE_POLL_RESULTS_TTL_SECONDS,
  CLOSED_POLL_RESULTS_TTL_SECONDS,
} from '../stores/redisVoteResults.store.js';
import {
  canViewerSeeAggregateResults,
  formatResultsForViewer,
  toPollResultsSocketUpdate,
  toVoteRecordResponseDto,
  type CastVoteResponseDto,
  type PollResultsResponseDto,
} from '../votes.dtos.js';
import type {
  AuthoritativePollSnapshot,
  PollMetadataForResults,
  PollRealtimePublisher,
  RedisCachedPollSnapshot,
  VoteReconciliationDispatcher,
  VoteReconciliationJobData,
  VoteRepository,
  VoteResultsStore,
} from '../votes.types.js';
import type { CastVoteRequestDto } from '../votes.validators.js';

export interface VoteServiceDeps {
  voteRepository: VoteRepository;
  voteResultsStore: VoteResultsStore;
  roomMembershipReader: RoomMembershipReader;
  logger: AppLogger;
  reconciliationDispatcher?: VoteReconciliationDispatcher;
  realtimePublisher?: PollRealtimePublisher;
  nowFn?: () => Date;
}

function buildCountsMap(snapshot: AuthoritativePollSnapshot): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const option of snapshot.options) {
    counts[option.optionId] = option.votes;
  }
  return counts;
}

function buildSnapshotFromRedisAndMeta(
  pollMeta: PollMetadataForResults,
  redisSnapshot: RedisCachedPollSnapshot,
): AuthoritativePollSnapshot {
  let totalVotes = 0;
  const options = pollMeta.options.map((opt) => {
    const votes = redisSnapshot.countsByOptionId[opt.id] ?? 0;
    totalVotes += votes;
    return {
      optionId: opt.id,
      text: opt.text,
      votes,
    };
  });

  return {
    pollId: pollMeta.pollId,
    roomId: pollMeta.roomId,
    ownerId: pollMeta.ownerId,
    status: redisSnapshot.status,
    resultVersion: redisSnapshot.watermark,
    totalVotes,
    options,
    updatedAt: pollMeta.updatedAt,
  };
}

export class VoteService {
  private readonly voteRepository: VoteRepository;
  private readonly voteResultsStore: VoteResultsStore;
  private readonly roomMembershipReader: RoomMembershipReader;
  private readonly logger: AppLogger;
  private readonly reconciliationDispatcher?: VoteReconciliationDispatcher;
  private readonly realtimePublisher?: PollRealtimePublisher;
  private readonly nowFn: () => Date;
  private readonly inFlightRebuilds = new Map<string, Promise<AuthoritativePollSnapshot | null>>();

  constructor(deps: VoteServiceDeps) {
    this.voteRepository = deps.voteRepository;
    this.voteResultsStore = deps.voteResultsStore;
    this.roomMembershipReader = deps.roomMembershipReader;
    this.logger = deps.logger;
    this.reconciliationDispatcher = deps.reconciliationDispatcher;
    this.realtimePublisher = deps.realtimePublisher;
    this.nowFn = deps.nowFn ?? (() => new Date());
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

  private async enqueueReconciliationBestEffort(job: VoteReconciliationJobData): Promise<void> {
    if (!this.reconciliationDispatcher) {
      return;
    }

    try {
      await this.reconciliationDispatcher.enqueueReconciliation(job);
    } catch (error) {
      this.logger.warn(
        {
          roomId: job.roomId,
          pollId: job.pollId,
          eventSequence: job.eventSequence,
          reason: job.reason,
          err: error,
        },
        'Failed to enqueue poll result reconciliation job',
      );
    }
  }

  /**
   * Coalesces concurrent rebuilds per pollId, taking a MongoDB snapshot inside a single
   * transaction and installing it through SET_REBUILT_RESULTS_LUA.
   */
  public async rebuildResultsFromMongo(
    roomId: string,
    pollId: string,
    options?: { throwOnRedisError?: boolean },
  ): Promise<AuthoritativePollSnapshot | null> {
    const existing = this.inFlightRebuilds.get(pollId);
    if (existing) {
      return existing;
    }

    const promise = (async (): Promise<AuthoritativePollSnapshot | null> => {
      const snapshot = await this.voteRepository.buildAuthoritativeSnapshot(roomId, pollId);
      if (!snapshot || snapshot.status === 'draft') {
        return snapshot;
      }

      try {
        const outcome = await this.voteResultsStore.installRebuiltSnapshot({
          pollId: snapshot.pollId,
          status: snapshot.status,
          watermark: snapshot.resultVersion,
          totalVotes: snapshot.totalVotes,
          countsByOptionId: buildCountsMap(snapshot),
          ttlSeconds:
            snapshot.status === 'closed'
              ? CLOSED_POLL_RESULTS_TTL_SECONDS
              : ACTIVE_POLL_RESULTS_TTL_SECONDS,
        });

        if (outcome.status === 'kept_newer') {
          const pollMeta: PollMetadataForResults = {
            pollId: snapshot.pollId,
            roomId: snapshot.roomId,
            ownerId: snapshot.ownerId,
            status: outcome.snapshot.status,
            eventSequence: outcome.snapshot.watermark,
            options: snapshot.options.map((o) => ({ id: o.optionId, text: o.text })),
            updatedAt: snapshot.updatedAt,
          };
          return buildSnapshotFromRedisAndMeta(pollMeta, outcome.snapshot);
        }

        return snapshot;
      } catch (error) {
        if (options?.throwOnRedisError) {
          throw error;
        }
        this.logger.warn(
          { roomId, pollId, eventSequence: snapshot.resultVersion, err: error },
          'Failed to install rebuilt poll results into Redis; serving MongoDB authoritative snapshot',
        );
        return snapshot;
      }
    })().finally(() => {
      this.inFlightRebuilds.delete(pollId);
    });

    this.inFlightRebuilds.set(pollId, promise);
    return promise;
  }

  private async resolvePostVoteSnapshot(params: {
    roomId: string;
    pollId: string;
    optionId: string;
    eventSequence: number;
    pollMeta: PollMetadataForResults;
  }): Promise<AuthoritativePollSnapshot> {
    const { roomId, pollId, optionId, eventSequence, pollMeta } = params;

    try {
      const luaOutcome = await this.voteResultsStore.applyVoteIfContiguous({
        pollId,
        optionId,
        eventSequence,
        ttlSeconds: ACTIVE_POLL_RESULTS_TTL_SECONDS,
      });

      if (
        (luaOutcome.status === 'applied' || luaOutcome.status === 'already_applied') &&
        luaOutcome.snapshot.watermark >= eventSequence
      ) {
        return buildSnapshotFromRedisAndMeta(pollMeta, luaOutcome.snapshot);
      }

      const rebuilt = await this.rebuildResultsFromMongo(roomId, pollId);
      if (rebuilt && rebuilt.resultVersion >= eventSequence) {
        return rebuilt;
      }
    } catch (error) {
      this.logger.warn(
        { roomId, pollId, eventSequence, err: error },
        'Redis live counter sync failed after durable MongoDB vote commit; falling back to MongoDB snapshot',
      );
      await this.enqueueReconciliationBestEffort({
        roomId,
        pollId,
        eventSequence,
        reason: 'vote_sync_failure',
      });
    }

    const fallback = await this.voteRepository.buildAuthoritativeSnapshot(roomId, pollId);
    if (!fallback) {
      throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
    }
    return fallback;
  }

  private async publishSnapshotSafely(snapshot: AuthoritativePollSnapshot): Promise<void> {
    if (!this.realtimePublisher || snapshot.status === 'draft') {
      return;
    }

    const payload = toPollResultsSocketUpdate(snapshot);
    try {
      await this.realtimePublisher.publishPollResultsUpdated({
        roomId: snapshot.roomId,
        pollId: snapshot.pollId,
        ownerId: snapshot.ownerId,
        payload,
        filterEntitledUserIds: (candidateUserIds) =>
          this.voteRepository.findVotedUserIdsForPoll(snapshot.pollId, candidateUserIds),
      });
    } catch (error) {
      this.logger.warn(
        { roomId: snapshot.roomId, pollId: snapshot.pollId, err: error },
        'Failed to publish real-time poll results update',
      );
    }
  }

  public async castVote(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
    input: CastVoteRequestDto,
  ): Promise<CastVoteResponseDto> {
    const roomRole = await this.requireRoomRole(roomId, user.userId);

    // Fast pre-check avoids unnecessary transactions on invalid options, drafts, or closed polls.
    const precheckMeta = await this.voteRepository.findPollMetadata(roomId, pollId);
    if (!precheckMeta) {
      throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
    }
    if (precheckMeta.status === 'draft') {
      throw new ConflictError('Draft polls do not accept votes', ERROR_CODES.POLL_NOT_ACTIVE);
    }
    if (precheckMeta.status === 'closed') {
      throw new ConflictError(
        'Poll is closed and no longer accepts votes',
        ERROR_CODES.POLL_CLOSED,
      );
    }
    if (!precheckMeta.options.some((opt) => opt.id === input.optionId)) {
      throw new ValidationError('Selected option does not belong to this poll', [
        {
          location: 'body',
          path: 'optionId',
          message: 'Selected option does not belong to this poll',
        },
      ]);
    }

    const outcome = await this.voteRepository.castVote({
      roomId,
      pollId,
      userId: user.userId,
      optionId: input.optionId,
      now: this.nowFn(),
    });

    switch (outcome.status) {
      case 'poll_not_found':
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      case 'poll_not_active':
        throw outcome.currentStatus === 'closed'
          ? new ConflictError('Poll is closed and no longer accepts votes', ERROR_CODES.POLL_CLOSED)
          : new ConflictError('Draft polls do not accept votes', ERROR_CODES.POLL_NOT_ACTIVE);
      case 'invalid_option':
        throw new ValidationError('Selected option does not belong to this poll', [
          {
            location: 'body',
            path: 'optionId',
            message: 'Selected option does not belong to this poll',
          },
        ]);
      case 'already_voted':
        throw new ConflictError(
          'You have already voted on this poll',
          ERROR_CODES.VOTE_ALREADY_CAST,
        );
      case 'accepted': {
        this.logger.info(
          {
            userId: user.userId,
            roomId,
            pollId,
            optionId: outcome.vote.optionId,
            eventSequence: outcome.vote.eventSequence,
          },
          'Single-choice vote durably accepted',
        );

        const snapshot = await this.resolvePostVoteSnapshot({
          roomId,
          pollId,
          optionId: outcome.vote.optionId,
          eventSequence: outcome.vote.eventSequence,
          pollMeta: outcome.pollMeta,
        });

        await this.publishSnapshotSafely(snapshot);

        return {
          vote: toVoteRecordResponseDto(outcome.vote),
          results: formatResultsForViewer(snapshot, {
            userId: user.userId,
            roomRole,
            selectedOptionId: outcome.vote.optionId,
          }),
        };
      }
    }
  }

  public async getPollResults(
    user: AuthenticatedUser,
    roomId: string,
    pollId: string,
  ): Promise<PollResultsResponseDto> {
    const roomRole = await this.requireRoomRole(roomId, user.userId);

    const pollMeta = await this.voteRepository.findPollMetadata(roomId, pollId);
    if (!pollMeta) {
      throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
    }

    const userVote = await this.voteRepository.findUserVote(pollId, user.userId);
    const selectedOptionId = userVote?.optionId ?? null;
    const hasVoted = selectedOptionId !== null;

    if (
      !canViewerSeeAggregateResults({
        status: pollMeta.status,
        roomRole,
        userId: user.userId,
        ownerId: pollMeta.ownerId,
        hasVoted,
      })
    ) {
      return formatResultsForViewer(
        {
          pollId: pollMeta.pollId,
          roomId: pollMeta.roomId,
          ownerId: pollMeta.ownerId,
          status: pollMeta.status,
          resultVersion: 0,
          totalVotes: 0,
          options: pollMeta.options.map((opt) => ({
            optionId: opt.id,
            text: opt.text,
            votes: 0,
          })),
          updatedAt: pollMeta.updatedAt,
        },
        {
          userId: user.userId,
          roomRole,
          selectedOptionId,
        },
      );
    }

    try {
      const cached = await this.voteResultsStore.getResultsSnapshot(pollId);
      if (
        cached &&
        cached.watermark >= pollMeta.eventSequence &&
        cached.status === pollMeta.status
      ) {
        const snapshot = buildSnapshotFromRedisAndMeta(pollMeta, cached);
        return formatResultsForViewer(snapshot, {
          userId: user.userId,
          roomRole,
          selectedOptionId,
        });
      }

      const rebuilt = await this.rebuildResultsFromMongo(roomId, pollId);
      if (!rebuilt) {
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      }
      return formatResultsForViewer(rebuilt, {
        userId: user.userId,
        roomRole,
        selectedOptionId,
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw error;
      }
      this.logger.warn(
        { roomId, pollId, err: error },
        'Redis unavailable while reading poll results; falling back to MongoDB authoritative snapshot',
      );
      const fallback = await this.voteRepository.buildAuthoritativeSnapshot(roomId, pollId);
      if (!fallback) {
        throw new NotFoundError('Poll not found', ERROR_CODES.POLL_NOT_FOUND);
      }
      return formatResultsForViewer(fallback, {
        userId: user.userId,
        roomRole,
        selectedOptionId,
      });
    }
  }

  public async handlePollPublished(poll: PollEntity): Promise<void> {
    if (poll.status !== 'active') {
      return;
    }

    const countsByOptionId: Record<string, number> = {};
    for (const option of poll.options) {
      countsByOptionId[option.id] = 0;
    }

    try {
      await this.voteResultsStore.installRebuiltSnapshot({
        pollId: poll.id,
        status: 'active',
        watermark: poll.eventSequence,
        totalVotes: 0,
        countsByOptionId,
        ttlSeconds: ACTIVE_POLL_RESULTS_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.warn(
        { roomId: poll.roomId, pollId: poll.id, eventSequence: poll.eventSequence, err: error },
        'Failed to seed Redis baseline snapshot on poll publish',
      );
    }
  }

  public async handlePollClosed(poll: PollEntity): Promise<void> {
    if (poll.status !== 'closed') {
      return;
    }

    let snapshot: AuthoritativePollSnapshot | null;
    try {
      const luaOutcome = await this.voteResultsStore.applyCloseIfContiguous({
        pollId: poll.id,
        eventSequence: poll.eventSequence,
        ttlSeconds: CLOSED_POLL_RESULTS_TTL_SECONDS,
      });

      const pollMeta: PollMetadataForResults = {
        pollId: poll.id,
        roomId: poll.roomId,
        ownerId: poll.createdBy.id,
        status: poll.status,
        eventSequence: poll.eventSequence,
        options: poll.options,
        updatedAt: poll.updatedAt,
      };

      if (
        (luaOutcome.status === 'applied' || luaOutcome.status === 'already_applied') &&
        luaOutcome.snapshot.watermark >= poll.eventSequence
      ) {
        snapshot = buildSnapshotFromRedisAndMeta(pollMeta, luaOutcome.snapshot);
      } else {
        snapshot = await this.rebuildResultsFromMongo(poll.roomId, poll.id);
      }
    } catch (error) {
      this.logger.warn(
        { roomId: poll.roomId, pollId: poll.id, eventSequence: poll.eventSequence, err: error },
        'Redis close transition failed; rebuilding from MongoDB snapshot and queuing reconciliation',
      );
      await this.enqueueReconciliationBestEffort({
        roomId: poll.roomId,
        pollId: poll.id,
        eventSequence: poll.eventSequence,
        reason: 'close_verify',
      });
      snapshot = await this.voteRepository.buildAuthoritativeSnapshot(poll.roomId, poll.id);
    }

    if (snapshot) {
      await this.publishSnapshotSafely(snapshot);
    }
  }

  public async reconcilePollResults(job: VoteReconciliationJobData): Promise<boolean> {
    const snapshot = await this.rebuildResultsFromMongo(job.roomId, job.pollId, {
      throwOnRedisError: true,
    });
    if (!snapshot) {
      return false;
    }

    this.logger.info(
      {
        roomId: job.roomId,
        pollId: job.pollId,
        eventSequence: snapshot.resultVersion,
        totalVotes: snapshot.totalVotes,
        reason: job.reason,
      },
      'Poll results reconciled cleanly from MongoDB',
    );
    return true;
  }
}
