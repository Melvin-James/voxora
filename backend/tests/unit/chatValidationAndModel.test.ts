import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { toChatMessageResponseDto } from '../../src/modules/chat/chat.dtos.js';
import {
  CHAT_VALIDATION_RULES,
  decodeChatCursor,
  editChatMessageBodySchema,
  encodeChatCursor,
  listChatMessagesQuerySchema,
  roomChatMessageItemParamsSchema,
  roomChatParamsSchema,
  sendChatMessageBodySchema,
  socketTypingSchema,
} from '../../src/modules/chat/chat.validators.js';
import { ChatMessageModel } from '../../src/modules/chat/models/chatMessage.model.js';

describe('Chat Validation, Mongoose Schema & Indexes, and Response DTOs', () => {
  it('validates message content, clientMessageId, strict unknown fields, and ObjectId params', () => {
    const validSend = sendChatMessageBodySchema.safeParse({
      content: '   Hello Voxora team!   ',
      clientMessageId: 'client-msg-0001',
    });
    expect(validSend.success).toBe(true);
    if (validSend.success) {
      expect(validSend.data.content).toBe('Hello Voxora team!');
      expect(validSend.data.clientMessageId).toBe('client-msg-0001');
    }

    expect(
      sendChatMessageBodySchema.safeParse({
        content: '   \n\t  ',
        clientMessageId: 'client-msg-0001',
      }).success,
    ).toBe(false);

    expect(
      sendChatMessageBodySchema.safeParse({
        content: 'x'.repeat(CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH + 1),
        clientMessageId: 'client-msg-0001',
      }).success,
    ).toBe(false);

    expect(
      sendChatMessageBodySchema.safeParse({
        content: 'Valid',
        clientMessageId: 'short',
      }).success,
    ).toBe(false);

    expect(
      sendChatMessageBodySchema.safeParse({
        content: 'Valid',
        clientMessageId: 'client-msg-0001',
        senderId: 'injected-user',
      }).success,
    ).toBe(false);

    expect(editChatMessageBodySchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(roomChatParamsSchema.safeParse({ roomId: 'ABCDEF1234567890ABCDEF12' }).success).toBe(
      true,
    );
    expect(roomChatParamsSchema.safeParse({ roomId: 'invalid-id' }).success).toBe(false);
    expect(
      roomChatMessageItemParamsSchema.safeParse({
        roomId: '507f1f77bcf86cd799439011',
        messageId: 'bad',
      }).success,
    ).toBe(false);
    expect(socketTypingSchema.safeParse({ roomId: '507f1f77bcf86cd799439011' }).success).toBe(true);
  });

  it('validates cursor pagination limits and encodes/decodes cursors strictly', () => {
    const id = '507f1f77bcf86cd799439099';
    const encoded = encodeChatCursor({ createdAtMs: 1735689600000, id });
    expect(decodeChatCursor(encoded)).toEqual({ createdAtMs: 1735689600000, id });
    expect(decodeChatCursor(`${encoded}=`)).toBeNull();
    expect(decodeChatCursor('not-valid-base64')).toBeNull();

    const parsedQuery = listChatMessagesQuerySchema.safeParse({
      limit: '25',
      cursor: encoded,
    });
    expect(parsedQuery.success).toBe(true);
    if (parsedQuery.success) {
      expect(parsedQuery.data.limit).toBe(25);
      expect(parsedQuery.data.cursor).toEqual({ createdAtMs: 1735689600000, id });
    }

    expect(listChatMessagesQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(
      listChatMessagesQuerySchema.safeParse({
        limit: String(CHAT_VALIDATION_RULES.MAX_LIST_LIMIT + 1),
      }).success,
    ).toBe(false);
    expect(listChatMessagesQuerySchema.safeParse({ cursor: 'bad-cursor' }).success).toBe(false);
  });

  it('defines ChatMessageModel indexes for history pagination and idempotency and hides deleted content', () => {
    const indexes = ChatMessageModel.schema.indexes();

    const historyIndex = indexes.find(
      ([fields]) => fields.roomId === 1 && fields.createdAt === -1 && fields._id === -1,
    );
    expect(historyIndex).toBeDefined();

    const idempotencyIndex = indexes.find(
      ([fields]) => fields.roomId === 1 && fields.senderId === 1 && fields.clientMessageId === 1,
    );
    expect(idempotencyIndex?.[1]?.unique).toBe(true);

    // Schema rejects active empty messages but permits cleared content on soft-deleted docs
    const emptyActiveDoc = new ChatMessageModel({
      roomId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      content: '   ',
      clientMessageId: 'client-msg-1234',
      deletedAt: null,
    });
    expect(emptyActiveDoc.validateSync()?.errors.content).toBeDefined();

    const softDeletedDoc = new ChatMessageModel({
      roomId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      content: '',
      clientMessageId: 'client-msg-1234',
      deletedAt: new Date(),
    });
    expect(softDeletedDoc.validateSync()).toBeUndefined();

    const deletedDto = toChatMessageResponseDto({
      id: 'msg-1',
      roomId: 'room-1',
      sender: { id: 'user-1', displayName: 'Alice' },
      content: 'leaked content should be hidden',
      clientMessageId: 'client-msg-1234',
      editedAt: null,
      deletedAt: new Date('2026-12-31T12:00:00.000Z'),
      createdAt: new Date('2026-12-31T11:59:00.000Z'),
      updatedAt: new Date('2026-12-31T12:00:00.000Z'),
    });
    expect(deletedDto.deleted).toBe(true);
    expect(deletedDto.content).toBeNull();
  });
});
