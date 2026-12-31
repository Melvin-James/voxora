import mongoose, { type QueryFilter } from 'mongoose';
import { UserModel } from '../../auth/models/user.model.js';
import type {
  ChatMessageEntity,
  ChatMessageRepository,
  CreateChatMessageRepoInput,
  CreateChatMessageRepoOutcome,
  DeleteChatMessageRepoInput,
  DeleteChatMessageRepoOutcome,
  EditChatMessageRepoInput,
  EditChatMessageRepoOutcome,
  ListRoomChatMessagesRepoInput,
  ListRoomChatMessagesRepoResult,
} from '../chat.types.js';
import { encodeChatCursor } from '../chat.validators.js';
import { ChatMessageModel, type ChatMessageDocument } from '../models/chatMessage.model.js';

type LeanChatMessageRecord = Pick<
  ChatMessageDocument,
  | '_id'
  | 'roomId'
  | 'senderId'
  | 'content'
  | 'clientMessageId'
  | 'editedAt'
  | 'deletedAt'
  | 'createdAt'
  | 'updatedAt'
>;

const CHAT_SELECT_FIELDS =
  '_id roomId senderId content clientMessageId editedAt deletedAt createdAt updatedAt';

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

function mapChatMessageRecord(
  doc: LeanChatMessageRecord,
  senderDisplayName: string,
): ChatMessageEntity {
  const isDeleted = doc.deletedAt !== null && doc.deletedAt !== undefined;
  return {
    id: doc._id.toString(),
    roomId: doc.roomId.toString(),
    sender: {
      id: doc.senderId.toString(),
      displayName: senderDisplayName,
    },
    content: isDeleted ? null : doc.content,
    clientMessageId: doc.clientMessageId,
    editedAt: doc.editedAt ?? null,
    deletedAt: doc.deletedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongooseChatRepository implements ChatMessageRepository {
  private async getSenderDisplayName(senderId: mongoose.Types.ObjectId): Promise<string> {
    const user = await UserModel.findById(senderId).select('displayName').lean().exec();
    return user?.displayName ?? 'Room Member';
  }

  private async getSenderDisplayNamesBatch(
    senderIds: mongoose.Types.ObjectId[],
  ): Promise<Map<string, string>> {
    if (senderIds.length === 0) {
      return new Map();
    }

    const uniqueIds = Array.from(new Set(senderIds.map((id) => id.toString()))).map(
      (id) => new mongoose.Types.ObjectId(id),
    );

    const users = await UserModel.find({ _id: { $in: uniqueIds } })
      .select('_id displayName')
      .lean()
      .exec();

    const names = new Map<string, string>();
    for (const user of users) {
      names.set(user._id.toString(), user.displayName ?? 'Room Member');
    }
    return names;
  }

  public async createMessageIdempotently(
    input: CreateChatMessageRepoInput,
  ): Promise<CreateChatMessageRepoOutcome> {
    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const senderObjectId = new mongoose.Types.ObjectId(input.senderId);

    try {
      const createdDoc = await ChatMessageModel.create({
        roomId: roomObjectId,
        senderId: senderObjectId,
        content: input.content,
        clientMessageId: input.clientMessageId,
        editedAt: null,
        deletedAt: null,
      });

      return {
        status: 'created',
        message: mapChatMessageRecord(
          createdDoc.toObject() as LeanChatMessageRecord,
          input.senderDisplayName,
        ),
      };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      const existing = await ChatMessageModel.findOne({
        roomId: roomObjectId,
        senderId: senderObjectId,
        clientMessageId: input.clientMessageId,
      })
        .select(CHAT_SELECT_FIELDS)
        .lean()
        .exec();

      if (!existing) {
        throw error;
      }

      const displayName = await this.getSenderDisplayName(existing.senderId);
      return {
        status: 'duplicate',
        message: mapChatMessageRecord(existing, displayName),
      };
    }
  }

  public async listRoomMessages(
    input: ListRoomChatMessagesRepoInput,
  ): Promise<ListRoomChatMessagesRepoResult> {
    if (!mongoose.isValidObjectId(input.roomId)) {
      return { messages: [], nextCursor: null, hasMore: false };
    }

    const filter: QueryFilter<ChatMessageDocument> = {
      roomId: new mongoose.Types.ObjectId(input.roomId),
    };

    if (input.cursor) {
      const cursorDate = new Date(input.cursor.createdAtMs);
      const cursorId = new mongoose.Types.ObjectId(input.cursor.id);
      filter.$or = [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: cursorId } },
      ];
    }

    const docs = await ChatMessageModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .select(CHAT_SELECT_FIELDS)
      .lean()
      .exec();

    const hasMore = docs.length > input.limit;
    const pageDocs = hasMore ? docs.slice(0, input.limit) : docs;

    const senderNames = await this.getSenderDisplayNamesBatch(pageDocs.map((doc) => doc.senderId));

    const messages = pageDocs.map((doc) =>
      mapChatMessageRecord(doc, senderNames.get(doc.senderId.toString()) ?? 'Room Member'),
    );

    const lastDoc = pageDocs[pageDocs.length - 1];
    const nextCursor =
      hasMore && lastDoc
        ? encodeChatCursor({
            createdAtMs: lastDoc.createdAt.getTime(),
            id: lastDoc._id.toString(),
          })
        : null;

    return {
      messages,
      nextCursor,
      hasMore,
    };
  }

  public async editMessage(input: EditChatMessageRepoInput): Promise<EditChatMessageRepoOutcome> {
    if (!mongoose.isValidObjectId(input.roomId) || !mongoose.isValidObjectId(input.messageId)) {
      return { status: 'not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const messageObjectId = new mongoose.Types.ObjectId(input.messageId);
    const senderObjectId = new mongoose.Types.ObjectId(input.senderId);

    const updated = await ChatMessageModel.findOneAndUpdate(
      {
        _id: messageObjectId,
        roomId: roomObjectId,
        senderId: senderObjectId,
        deletedAt: null,
      },
      {
        $set: {
          content: input.content,
          editedAt: input.now,
        },
      },
      { returnDocument: 'after' },
    )
      .select(CHAT_SELECT_FIELDS)
      .lean()
      .exec();

    if (updated) {
      const displayName = await this.getSenderDisplayName(updated.senderId);
      return { status: 'updated', message: mapChatMessageRecord(updated, displayName) };
    }

    const existing = await ChatMessageModel.findOne({
      _id: messageObjectId,
      roomId: roomObjectId,
    })
      .select('_id senderId deletedAt')
      .lean()
      .exec();

    if (!existing) {
      return { status: 'not_found' };
    }
    if (existing.senderId.toString() !== input.senderId) {
      return { status: 'forbidden' };
    }
    return { status: 'deleted' };
  }

  public async softDeleteMessage(
    input: DeleteChatMessageRepoInput,
  ): Promise<DeleteChatMessageRepoOutcome> {
    if (!mongoose.isValidObjectId(input.roomId) || !mongoose.isValidObjectId(input.messageId)) {
      return { status: 'not_found' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const messageObjectId = new mongoose.Types.ObjectId(input.messageId);
    const senderObjectId = new mongoose.Types.ObjectId(input.senderId);

    const deletedDoc = await ChatMessageModel.findOneAndUpdate(
      {
        _id: messageObjectId,
        roomId: roomObjectId,
        senderId: senderObjectId,
        deletedAt: null,
      },
      {
        $set: {
          content: '',
          deletedAt: input.now,
        },
      },
      { returnDocument: 'after' },
    )
      .select(CHAT_SELECT_FIELDS)
      .lean()
      .exec();

    if (deletedDoc) {
      const displayName = await this.getSenderDisplayName(deletedDoc.senderId);
      return { status: 'deleted', message: mapChatMessageRecord(deletedDoc, displayName) };
    }

    const existing = await ChatMessageModel.findOne({
      _id: messageObjectId,
      roomId: roomObjectId,
    })
      .select(CHAT_SELECT_FIELDS)
      .lean()
      .exec();

    if (!existing) {
      return { status: 'not_found' };
    }
    if (existing.senderId.toString() !== input.senderId) {
      return { status: 'forbidden' };
    }

    const displayName = await this.getSenderDisplayName(existing.senderId);
    return { status: 'already_deleted', message: mapChatMessageRecord(existing, displayName) };
  }
}
