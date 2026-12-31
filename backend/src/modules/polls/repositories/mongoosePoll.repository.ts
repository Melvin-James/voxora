import mongoose, { type ClientSession, type QueryFilter } from 'mongoose';
import { runInMongoTransaction } from '../../../database/mongodb/mongooseClient.js';
import { UserModel } from '../../auth/models/user.model.js';
import { PollModel, type PollDocument } from '../models/poll.model.js';
import {
  type ClosePollOutcome,
  type CreateDraftPollInput,
  type ListRoomPollsInput,
  type ListRoomPollsResult,
  type PollEntity,
  type PollRepository,
  type PollStatus,
  type PublishPollOutcome,
  type UpdateDraftPollInput,
  type UpdateDraftPollOutcome,
} from '../polls.types.js';
import { encodePollCursor } from '../polls.validators.js';

type LeanPollRecord = Pick<
  PollDocument,
  | '_id'
  | 'roomId'
  | 'createdBy'
  | 'question'
  | 'options'
  | 'status'
  | 'publishedAt'
  | 'closedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  eventSequence?: number;
};

const POLL_SELECT_FIELDS =
  '_id roomId createdBy question options status eventSequence publishedAt closedAt createdAt updatedAt';

function mapPollRecord(doc: LeanPollRecord, creatorDisplayName: string): PollEntity {
  const creatorId = doc.createdBy.toString();
  return {
    id: doc._id.toString(),
    roomId: doc.roomId.toString(),
    createdBy: {
      id: creatorId,
      displayName: creatorDisplayName,
    },
    question: doc.question,
    options: doc.options.map((option) => ({
      id: option._id.toString(),
      text: option.text,
    })),
    status: doc.status as PollStatus,
    eventSequence: typeof doc.eventSequence === 'number' ? doc.eventSequence : 0,
    publishedAt: doc.publishedAt ?? null,
    closedAt: doc.closedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export type PollMongoTransactionRunner = <T>(
  work: (session: ClientSession) => Promise<T>,
) => Promise<T>;

export class MongoosePollRepository implements PollRepository {
  constructor(
    private readonly runTransaction: PollMongoTransactionRunner = runInMongoTransaction,
  ) {}

  private async getCreatorDisplayName(
    creatorId: mongoose.Types.ObjectId,
    session?: ClientSession,
  ): Promise<string> {
    const query = UserModel.findById(creatorId).select('displayName').lean();
    if (session) {
      query.session(session);
    }
    const user = await query.exec();
    return user?.displayName ?? 'Room Owner';
  }

  private async getCreatorDisplayNamesBatch(
    creatorIds: mongoose.Types.ObjectId[],
  ): Promise<Map<string, string>> {
    if (creatorIds.length === 0) {
      return new Map();
    }

    const uniqueIds = Array.from(new Set(creatorIds.map((id) => id.toString()))).map(
      (id) => new mongoose.Types.ObjectId(id),
    );

    const users = await UserModel.find({ _id: { $in: uniqueIds } })
      .select('_id displayName')
      .lean()
      .exec();

    const names = new Map<string, string>();
    for (const user of users) {
      names.set(user._id.toString(), user.displayName ?? 'Room Owner');
    }
    return names;
  }

  public async createDraftPoll(input: CreateDraftPollInput): Promise<PollEntity> {
    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const createdByObjectId = new mongoose.Types.ObjectId(input.createdById);
    const createdDoc = await PollModel.create({
      roomId: roomObjectId,
      createdBy: createdByObjectId,
      question: input.question,
      options: input.optionTexts.map((text) => ({
        _id: new mongoose.Types.ObjectId(),
        text,
      })),
      status: 'draft',
      eventSequence: 0,
      publishedAt: null,
      closedAt: null,
    });

    return mapPollRecord(createdDoc.toObject() as LeanPollRecord, input.createdByDisplayName);
  }

  public async findPollById(roomId: string, pollId: string): Promise<PollEntity | null> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(pollId)) {
      return null;
    }

    const doc = await PollModel.findOne({
      _id: new mongoose.Types.ObjectId(pollId),
      roomId: new mongoose.Types.ObjectId(roomId),
    })
      .select(POLL_SELECT_FIELDS)
      .lean()
      .exec();

    if (!doc) {
      return null;
    }

    const displayName = await this.getCreatorDisplayName(doc.createdBy);
    return mapPollRecord(doc, displayName);
  }

  public async listRoomPolls(input: ListRoomPollsInput): Promise<ListRoomPollsResult> {
    if (!mongoose.isValidObjectId(input.roomId)) {
      return { polls: [], nextCursor: null, hasMore: false };
    }

    const filter: QueryFilter<PollDocument> = {
      roomId: new mongoose.Types.ObjectId(input.roomId),
    };

    if (input.status) {
      filter.status = input.status;
    }

    if (input.cursor) {
      const cursorDate = new Date(input.cursor.createdAtMs);
      const cursorId = new mongoose.Types.ObjectId(input.cursor.id);
      filter.$or = [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: cursorId } },
      ];
    }

    const docs = await PollModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .select(POLL_SELECT_FIELDS)
      .lean()
      .exec();

    const hasMore = docs.length > input.limit;
    const pageDocs = hasMore ? docs.slice(0, input.limit) : docs;

    const creatorNames = await this.getCreatorDisplayNamesBatch(
      pageDocs.map((doc) => doc.createdBy),
    );

    const polls = pageDocs.map((doc) =>
      mapPollRecord(doc, creatorNames.get(doc.createdBy.toString()) ?? 'Room Owner'),
    );

    const lastDoc = pageDocs[pageDocs.length - 1];
    const nextCursor =
      hasMore && lastDoc
        ? encodePollCursor({
            createdAtMs: lastDoc.createdAt.getTime(),
            id: lastDoc._id.toString(),
          })
        : null;

    return {
      polls,
      nextCursor,
      hasMore,
    };
  }

  public async updateDraftPoll(input: UpdateDraftPollInput): Promise<UpdateDraftPollOutcome> {
    if (!mongoose.isValidObjectId(input.roomId) || !mongoose.isValidObjectId(input.pollId)) {
      return { status: 'not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const pollObjectId = new mongoose.Types.ObjectId(input.pollId);

    const retainedIds: string[] = [];
    const filter: QueryFilter<PollDocument> = {
      _id: pollObjectId,
      roomId: roomObjectId,
      status: 'draft',
    };

    const setPayload: Record<string, unknown> = {};
    if (input.question !== undefined) {
      setPayload.question = input.question;
    }

    if (input.options !== undefined) {
      const nextOptions = input.options.map((opt) => {
        if (opt.id) {
          retainedIds.push(opt.id);
          return {
            _id: new mongoose.Types.ObjectId(opt.id),
            text: opt.text,
          };
        }
        return {
          _id: new mongoose.Types.ObjectId(),
          text: opt.text,
        };
      });

      setPayload.options = nextOptions;
      if (retainedIds.length > 0) {
        filter['options._id'] = {
          $all: retainedIds.map((id) => new mongoose.Types.ObjectId(id)),
        };
      }
    }

    const updatedDoc = await PollModel.findOneAndUpdate(
      filter,
      { $set: setPayload },
      { returnDocument: 'after', runValidators: true },
    )
      .select(POLL_SELECT_FIELDS)
      .lean()
      .exec();

    if (updatedDoc) {
      const displayName = await this.getCreatorDisplayName(updatedDoc.createdBy);
      return {
        status: 'updated',
        poll: mapPollRecord(updatedDoc, displayName),
      };
    }

    const existing = await PollModel.findOne({ _id: pollObjectId, roomId: roomObjectId })
      .select('status options._id')
      .lean()
      .exec();

    if (!existing) {
      return { status: 'not_found' };
    }

    if (existing.status !== 'draft') {
      return { status: 'not_draft', currentStatus: existing.status as PollStatus };
    }

    if (retainedIds.length > 0) {
      const existingOptionIdSet = new Set(existing.options.map((option) => option._id.toString()));
      const invalidOptionIds = retainedIds.filter((id) => !existingOptionIdSet.has(id));
      if (invalidOptionIds.length > 0) {
        return { status: 'invalid_option_ids', invalidOptionIds };
      }
    }

    return { status: 'not_draft', currentStatus: existing.status as PollStatus };
  }

  public async publishPoll(
    roomId: string,
    pollId: string,
    now: Date = new Date(),
  ): Promise<PublishPollOutcome> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(pollId)) {
      return { status: 'not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(roomId);
    const pollObjectId = new mongoose.Types.ObjectId(pollId);

    const updatedDoc = await PollModel.findOneAndUpdate(
      {
        _id: pollObjectId,
        roomId: roomObjectId,
        status: 'draft',
        'options.1': { $exists: true },
      },
      {
        $set: {
          status: 'active',
          publishedAt: now,
        },
        $inc: {
          eventSequence: 1,
        },
      },
      { returnDocument: 'after', runValidators: true },
    )
      .select(POLL_SELECT_FIELDS)
      .lean()
      .exec();

    if (updatedDoc) {
      const displayName = await this.getCreatorDisplayName(updatedDoc.createdBy);
      return {
        status: 'updated',
        poll: mapPollRecord(updatedDoc, displayName),
      };
    }

    const existing = await PollModel.findOne({ _id: pollObjectId, roomId: roomObjectId })
      .select('status options._id')
      .lean()
      .exec();

    if (!existing) {
      return { status: 'not_found' };
    }

    if (existing.status === 'draft' && existing.options.length < 2) {
      return { status: 'insufficient_options' };
    }

    return {
      status: 'invalid_transition',
      currentStatus: existing.status as PollStatus,
    };
  }

  public async closePoll(
    roomId: string,
    pollId: string,
    now: Date = new Date(),
  ): Promise<ClosePollOutcome> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(pollId)) {
      return { status: 'not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(roomId);
    const pollObjectId = new mongoose.Types.ObjectId(pollId);

    return this.runTransaction(async (session) => {
      const updatedDoc = await PollModel.findOneAndUpdate(
        {
          _id: pollObjectId,
          roomId: roomObjectId,
          status: 'active',
        },
        {
          $set: {
            status: 'closed',
            closedAt: now,
          },
          $inc: {
            eventSequence: 1,
          },
        },
        { session, returnDocument: 'after', runValidators: true },
      )
        .select(POLL_SELECT_FIELDS)
        .lean()
        .exec();

      if (updatedDoc) {
        const displayName = await this.getCreatorDisplayName(updatedDoc.createdBy, session);
        return {
          status: 'updated',
          poll: mapPollRecord(updatedDoc, displayName),
        };
      }

      const existing = await PollModel.findOne({ _id: pollObjectId, roomId: roomObjectId })
        .select('status')
        .session(session)
        .lean()
        .exec();

      if (!existing) {
        return { status: 'not_found' };
      }

      return {
        status: 'invalid_transition',
        currentStatus: existing.status as PollStatus,
      };
    });
  }
}
