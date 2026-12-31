import { z } from 'zod';
import type { ChatCursor } from './chat.types.js';

export const CHAT_VALIDATION_RULES = {
  CONTENT_MIN_LENGTH: 1,
  CONTENT_MAX_LENGTH: 2000,
  CLIENT_MESSAGE_ID_MIN_LENGTH: 8,
  CLIENT_MESSAGE_ID_MAX_LENGTH: 128,
  DEFAULT_LIST_LIMIT: 30,
  MAX_LIST_LIMIT: 50,
  OBJECT_ID_REGEX: /^[a-fA-F0-9]{24}$/,
  CLIENT_MESSAGE_ID_REGEX: /^[a-zA-Z0-9:_-]{8,128}$/,
} as const;

export function encodeChatCursor(cursor: ChatCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAtMs, i: cursor.id }), 'utf8').toString(
    'base64url',
  );
}

export function decodeChatCursor(rawCursor: string): ChatCursor | null {
  try {
    const decodedJson = Buffer.from(rawCursor, 'base64url').toString('utf8');
    if (Buffer.from(decodedJson, 'utf8').toString('base64url') !== rawCursor) {
      return null;
    }

    const parsed: unknown = JSON.parse(decodedJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !('c' in record) || !('i' in record)) {
      return null;
    }

    const { c, i } = record;
    if (
      typeof c !== 'number' ||
      !Number.isSafeInteger(c) ||
      c < 0 ||
      typeof i !== 'string' ||
      !CHAT_VALIDATION_RULES.OBJECT_ID_REGEX.test(i)
    ) {
      return null;
    }

    return { createdAtMs: c, id: i.toLowerCase() };
  } catch {
    return null;
  }
}

const roomIdFieldSchema = z
  .string({ error: 'Room ID is required' })
  .trim()
  .regex(CHAT_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid room ID format')
  .transform((value) => value.toLowerCase());

const messageIdFieldSchema = z
  .string({ error: 'Message ID is required' })
  .trim()
  .regex(CHAT_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid message ID format')
  .transform((value) => value.toLowerCase());

const chatContentSchema = z
  .string({ error: 'Message content is required' })
  .trim()
  .min(CHAT_VALIDATION_RULES.CONTENT_MIN_LENGTH, 'Message cannot be empty')
  .max(
    CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH,
    `Message must be at most ${CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH} characters`,
  );

const clientMessageIdSchema = z
  .string({ error: 'Client message ID is required' })
  .trim()
  .min(CHAT_VALIDATION_RULES.CLIENT_MESSAGE_ID_MIN_LENGTH, 'Invalid client message ID')
  .max(CHAT_VALIDATION_RULES.CLIENT_MESSAGE_ID_MAX_LENGTH, 'Invalid client message ID')
  .regex(CHAT_VALIDATION_RULES.CLIENT_MESSAGE_ID_REGEX, 'Invalid client message ID format');

export const roomChatParamsSchema = z.strictObject({
  roomId: roomIdFieldSchema,
});

export const roomChatMessageItemParamsSchema = z.strictObject({
  roomId: roomIdFieldSchema,
  messageId: messageIdFieldSchema,
});

export const sendChatMessageBodySchema = z.strictObject({
  content: chatContentSchema,
  clientMessageId: clientMessageIdSchema,
});

export const editChatMessageBodySchema = z.strictObject({
  content: chatContentSchema,
});

export const listChatMessagesQuerySchema = z.strictObject({
  limit: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) {
        return CHAT_VALIDATION_RULES.DEFAULT_LIST_LIMIT;
      }
      if (typeof value !== 'string' && typeof value !== 'number') {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${CHAT_VALIDATION_RULES.MAX_LIST_LIMIT}`,
        });
        return z.NEVER;
      }
      const trimmed = String(value).trim();
      if (!/^\d+$/.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${CHAT_VALIDATION_RULES.MAX_LIST_LIMIT}`,
        });
        return z.NEVER;
      }
      const parsed = Number(trimmed);
      if (
        !Number.isInteger(parsed) ||
        parsed < 1 ||
        parsed > CHAT_VALIDATION_RULES.MAX_LIST_LIMIT
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${CHAT_VALIDATION_RULES.MAX_LIST_LIMIT}`,
        });
        return z.NEVER;
      }
      return parsed;
    }),
  cursor: z
    .string({ error: 'Invalid pagination cursor' })
    .trim()
    .min(1, 'Invalid pagination cursor')
    .transform((raw, ctx) => {
      const decoded = decodeChatCursor(raw);
      if (!decoded) {
        ctx.addIssue({
          code: 'custom',
          message: 'Invalid pagination cursor',
        });
        return z.NEVER;
      }
      return decoded;
    })
    .optional(),
});

export const socketSendChatMessageSchema = z.strictObject({
  roomId: roomIdFieldSchema,
  content: chatContentSchema,
  clientMessageId: clientMessageIdSchema,
});

export const socketEditChatMessageSchema = z.strictObject({
  roomId: roomIdFieldSchema,
  messageId: messageIdFieldSchema,
  content: chatContentSchema,
});

export const socketDeleteChatMessageSchema = z.strictObject({
  roomId: roomIdFieldSchema,
  messageId: messageIdFieldSchema,
});

export const socketTypingSchema = z.strictObject({
  roomId: roomIdFieldSchema,
});

export type RoomChatParamsDto = z.infer<typeof roomChatParamsSchema>;
export type RoomChatMessageItemParamsDto = z.infer<typeof roomChatMessageItemParamsSchema>;
export type SendChatMessageRequestDto = z.infer<typeof sendChatMessageBodySchema>;
export type EditChatMessageRequestDto = z.infer<typeof editChatMessageBodySchema>;
export type ListChatMessagesQueryDto = z.infer<typeof listChatMessagesQuerySchema>;
