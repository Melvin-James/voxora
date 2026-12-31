import mongoose, { type ClientSession } from 'mongoose';
import { runInMongoTransaction } from '../../../database/mongodb/mongooseClient.js';
import { PollModel } from '../../polls/models/poll.model.js';
import type { PollStatus } from '../../polls/polls.types.js';
import { VoteModel, type VoteDocument } from '../models/vote.model.js';
import type {
  AuthoritativePollSnapshot,
  CastVoteRepoInput,
  CastVoteRepoOutcome,
  PollMetadataForResults,
  PollOptionResultEntity,
  VoteEntity,
  VoteRepository,
} from '../votes.types.js';

export type VoteMongoTransactionRunner = <T>(
  work: (session: ClientSession) => Promise<T>,
) => Promise<T>;

class AbortInvalidOptionError extends Error {
  constructor() {
    super('Option does not belong to poll');
    this.name = 'AbortInvalidOptionError';
  }
}

class AbortDuplicateVoteError extends Error {
  constructor() {
    super('User has already voted on this poll');
    this.name = 'AbortDuplicateVoteError';
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as { code?: unknown; cause?: unknown };
  if (candidate.code === 11000) {
    return true;
  }
  if (candidate.cause && typeof candidate.cause === 'object') {
    return (candidate.cause as { code?: unknown }).code === 11000;
  }
  return false;
}

interface LeanPollForVote {
  _id: mongoose.Types.ObjectId;
  roomId: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  status: string;
  options: Array<{ _id: mongoose.Types.ObjectId; text: string }>;
  eventSequence?: number;
  updatedAt: Date;
}

function mapPollMetadata(doc: LeanPollForVote): PollMetadataForResults {
  return {
    pollId: doc._id.toString(),
    roomId: doc.roomId.toString(),
    ownerId: doc.createdBy.toString(),
    status: doc.status as PollStatus,
    eventSequence: typeof doc.eventSequence === 'number' ? doc.eventSequence : 0,
    options: doc.options.map((opt) => ({
      id: opt._id.toString(),
      text: opt.text,
    })),
    updatedAt: doc.updatedAt,
  };
}

function mapVoteDoc(doc: VoteDocument): VoteEntity {
  return {
    id: doc._id.toString(),
    pollId: doc.pollId.toString(),
    roomId: doc.roomId.toString(),
    userId: doc.userId.toString(),
    optionId: doc.optionId.toString(),
    eventSequence: doc.eventSequence,
    createdAt: doc.createdAt,
  };
}

export class MongooseVoteRepository implements VoteRepository {
  constructor(
    private readonly runTransaction: VoteMongoTransactionRunner = runInMongoTransaction,
  ) {}

  public async findPollMetadata(
    roomId: string,
    pollId: string,
  ): Promise<PollMetadataForResults | null> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(pollId)) {
      return null;
    }

    const doc = await PollModel.findOne({
      _id: new mongoose.Types.ObjectId(pollId),
      roomId: new mongoose.Types.ObjectId(roomId),
    })
      .select('_id roomId createdBy status options eventSequence updatedAt')
      .lean<LeanPollForVote>()
      .exec();

    return doc ? mapPollMetadata(doc) : null;
  }

  public async findUserVote(pollId: string, userId: string): Promise<{ optionId: string } | null> {
    if (!mongoose.isValidObjectId(pollId) || !mongoose.isValidObjectId(userId)) {
      return null;
    }

    const doc = await VoteModel.findOne({
      pollId: new mongoose.Types.ObjectId(pollId),
      userId: new mongoose.Types.ObjectId(userId),
    })
      .select('optionId')
      .lean()
      .exec();

    return doc ? { optionId: doc.optionId.toString() } : null;
  }

  public async findVotedUserIdsForPoll(
    pollId: string,
    candidateUserIds: string[],
  ): Promise<Set<string>> {
    if (!mongoose.isValidObjectId(pollId) || candidateUserIds.length === 0) {
      return new Set();
    }

    const validUserObjectIds = Array.from(new Set(candidateUserIds))
      .filter((id) => mongoose.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    if (validUserObjectIds.length === 0) {
      return new Set();
    }

    const docs = await VoteModel.find({
      pollId: new mongoose.Types.ObjectId(pollId),
      userId: { $in: validUserObjectIds },
    })
      .select('userId -_id')
      .lean()
      .exec();

    return new Set(docs.map((doc) => doc.userId.toString()));
  }

  public async castVote(input: CastVoteRepoInput): Promise<CastVoteRepoOutcome> {
    if (
      !mongoose.isValidObjectId(input.roomId) ||
      !mongoose.isValidObjectId(input.pollId) ||
      !mongoose.isValidObjectId(input.userId) ||
      !mongoose.isValidObjectId(input.optionId)
    ) {
      return { status: 'poll_not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const pollObjectId = new mongoose.Types.ObjectId(input.pollId);
    const userObjectId = new mongoose.Types.ObjectId(input.userId);
    const optionObjectId = new mongoose.Types.ObjectId(input.optionId);
    const createdAt = input.now ?? new Date();

    try {
      return await this.runTransaction(async (session) => {
        const updatedPoll = await PollModel.findOneAndUpdate(
          {
            _id: pollObjectId,
            roomId: roomObjectId,
            status: 'active',
          },
          {
            $inc: { eventSequence: 1 },
          },
          {
            session,
            returnDocument: 'after',
            runValidators: true,
          },
        )
          .select('_id roomId createdBy status options eventSequence updatedAt')
          .lean<LeanPollForVote>()
          .exec();

        if (!updatedPoll) {
          const existing = await PollModel.findOne({
            _id: pollObjectId,
            roomId: roomObjectId,
          })
            .select('status')
            .session(session)
            .lean()
            .exec();

          if (!existing) {
            return { status: 'poll_not_found' };
          }

          return {
            status: 'poll_not_active',
            currentStatus: existing.status as 'draft' | 'closed',
          };
        }

        const pollMeta = mapPollMetadata(updatedPoll);
        const optionExists = pollMeta.options.some((opt) => opt.id === input.optionId);
        if (!optionExists) {
          throw new AbortInvalidOptionError();
        }

        try {
          const [createdVote] = await VoteModel.create(
            [
              {
                pollId: pollObjectId,
                roomId: roomObjectId,
                userId: userObjectId,
                optionId: optionObjectId,
                eventSequence: pollMeta.eventSequence,
                createdAt,
              },
            ],
            { session },
          );

          if (!createdVote) {
            throw new Error('Failed to persist vote record');
          }

          return {
            status: 'accepted',
            vote: mapVoteDoc(createdVote),
            pollMeta,
          };
        } catch (error) {
          if (isDuplicateKeyError(error)) {
            throw new AbortDuplicateVoteError();
          }
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof AbortInvalidOptionError) {
        return { status: 'invalid_option' };
      }
      if (error instanceof AbortDuplicateVoteError) {
        return { status: 'already_voted' };
      }
      throw error;
    }
  }

  public async buildAuthoritativeSnapshot(
    roomId: string,
    pollId: string,
  ): Promise<AuthoritativePollSnapshot | null> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(pollId)) {
      return null;
    }

    const roomObjectId = new mongoose.Types.ObjectId(roomId);
    const pollObjectId = new mongoose.Types.ObjectId(pollId);

    return this.runTransaction(async (session) => {
      const poll = await PollModel.findOne({
        _id: pollObjectId,
        roomId: roomObjectId,
      })
        .select('_id roomId createdBy status options eventSequence updatedAt')
        .session(session)
        .lean<LeanPollForVote>()
        .exec();

      if (!poll) {
        return null;
      }

      const eventSequence = typeof poll.eventSequence === 'number' ? poll.eventSequence : 0;

      const grouped = await VoteModel.aggregate<{
        _id: mongoose.Types.ObjectId;
        count: number;
      }>([
        {
          $match: {
            pollId: pollObjectId,
            eventSequence: { $lte: eventSequence },
          },
        },
        {
          $group: {
            _id: '$optionId',
            count: { $sum: 1 },
          },
        },
      ])
        .session(session)
        .exec();

      const countsByOptionId = new Map<string, number>();
      for (const entry of grouped) {
        countsByOptionId.set(entry._id.toString(), entry.count);
      }

      let totalVotes = 0;
      const options: PollOptionResultEntity[] = poll.options.map((opt) => {
        const optId = opt._id.toString();
        const votes = countsByOptionId.get(optId) ?? 0;
        totalVotes += votes;
        return {
          optionId: optId,
          text: opt.text,
          votes,
        };
      });

      return {
        pollId: poll._id.toString(),
        roomId: poll.roomId.toString(),
        ownerId: poll.createdBy.toString(),
        status: poll.status as PollStatus,
        resultVersion: eventSequence,
        totalVotes,
        options,
        updatedAt: poll.updatedAt,
      };
    });
  }
}
