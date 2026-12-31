import mongoose from 'mongoose';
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

interface StoredChatMessageRecord {
  id: string;
  roomId: string;
  senderId: string;
  senderDisplayName: string;
  content: string | null;
  clientMessageId: string;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function cloneChatMessage(record: StoredChatMessageRecord): ChatMessageEntity {
  const isDeleted = record.deletedAt !== null;
  return {
    id: record.id,
    roomId: record.roomId,
    sender: {
      id: record.senderId,
      displayName: record.senderDisplayName,
    },
    content: isDeleted ? null : record.content,
    clientMessageId: record.clientMessageId,
    editedAt: record.editedAt ? new Date(record.editedAt.getTime()) : null,
    deletedAt: record.deletedAt ? new Date(record.deletedAt.getTime()) : null,
    createdAt: new Date(record.createdAt.getTime()),
    updatedAt: new Date(record.updatedAt.getTime()),
  };
}

export class InMemoryChatRepository implements ChatMessageRepository {
  private readonly messages = new Map<string, StoredChatMessageRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private sequenceCounter = 0;

  private buildIdempotencyKey(roomId: string, senderId: string, clientMessageId: string): string {
    return `${roomId}:${senderId}:${clientMessageId}`;
  }

  public async createMessageIdempotently(
    input: CreateChatMessageRepoInput,
  ): Promise<CreateChatMessageRepoOutcome> {
    const idempKey = this.buildIdempotencyKey(input.roomId, input.senderId, input.clientMessageId);
    const existingId = this.idempotencyIndex.get(idempKey);
    if (existingId) {
      const existing = this.messages.get(existingId);
      if (existing) {
        return {
          status: 'duplicate',
          message: cloneChatMessage(existing),
        };
      }
    }

    const baseTime = input.now ? input.now.getTime() : Date.now();
    this.sequenceCounter += 1;
    const now = new Date(baseTime + (input.now ? 0 : this.sequenceCounter));
    const id = new mongoose.Types.ObjectId().toString();

    const record: StoredChatMessageRecord = {
      id,
      roomId: input.roomId,
      senderId: input.senderId,
      senderDisplayName: input.senderDisplayName,
      content: input.content,
      clientMessageId: input.clientMessageId,
      editedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.messages.set(id, record);
    this.idempotencyIndex.set(idempKey, id);

    return {
      status: 'created',
      message: cloneChatMessage(record),
    };
  }

  public async listRoomMessages(
    input: ListRoomChatMessagesRepoInput,
  ): Promise<ListRoomChatMessagesRepoResult> {
    const sorted = Array.from(this.messages.values())
      .filter((msg) => msg.roomId === input.roomId)
      .sort((a, b) => {
        const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
        if (timeDiff !== 0) {
          return timeDiff;
        }
        return b.id.localeCompare(a.id);
      });

    const filtered = input.cursor
      ? sorted.filter((msg) => {
          const msgMs = msg.createdAt.getTime();
          return (
            msgMs < input.cursor!.createdAtMs ||
            (msgMs === input.cursor!.createdAtMs && msg.id < input.cursor!.id)
          );
        })
      : sorted;

    const hasMore = filtered.length > input.limit;
    const page = hasMore ? filtered.slice(0, input.limit) : filtered;
    const last = page[page.length - 1];

    return {
      messages: page.map(cloneChatMessage),
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeChatCursor({
              createdAtMs: last.createdAt.getTime(),
              id: last.id,
            })
          : null,
    };
  }

  public async editMessage(input: EditChatMessageRepoInput): Promise<EditChatMessageRepoOutcome> {
    const existing = this.messages.get(input.messageId);
    if (!existing || existing.roomId !== input.roomId) {
      return { status: 'not_found' };
    }
    if (existing.senderId !== input.senderId) {
      return { status: 'forbidden' };
    }
    if (existing.deletedAt !== null) {
      return { status: 'deleted' };
    }

    existing.content = input.content;
    existing.editedAt = new Date(input.now.getTime());
    existing.updatedAt = new Date(input.now.getTime());

    return { status: 'updated', message: cloneChatMessage(existing) };
  }

  public async softDeleteMessage(
    input: DeleteChatMessageRepoInput,
  ): Promise<DeleteChatMessageRepoOutcome> {
    const existing = this.messages.get(input.messageId);
    if (!existing || existing.roomId !== input.roomId) {
      return { status: 'not_found' };
    }
    if (existing.senderId !== input.senderId) {
      return { status: 'forbidden' };
    }
    if (existing.deletedAt !== null) {
      return { status: 'already_deleted', message: cloneChatMessage(existing) };
    }

    existing.content = null;
    existing.deletedAt = new Date(input.now.getTime());
    existing.updatedAt = new Date(input.now.getTime());

    return { status: 'deleted', message: cloneChatMessage(existing) };
  }

  public clear(): void {
    this.messages.clear();
    this.idempotencyIndex.clear();
    this.sequenceCounter = 0;
  }
}
