import { z } from 'zod';
import { POLL_STATUSES, type PollCursor } from './polls.types.js';

export const POLL_VALIDATION_RULES = {
  QUESTION_MIN_LENGTH: 1,
  QUESTION_MAX_LENGTH: 200,
  OPTION_TEXT_MIN_LENGTH: 1,
  OPTION_TEXT_MAX_LENGTH: 100,
  MIN_OPTIONS: 2,
  MAX_OPTIONS: 10,
  DEFAULT_LIST_LIMIT: 20,
  MAX_LIST_LIMIT: 50,
  OBJECT_ID_REGEX: /^[a-fA-F0-9]{24}$/,
} as const;

export function encodePollCursor(cursor: PollCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAtMs, i: cursor.id }), 'utf8').toString(
    'base64url',
  );
}

export function decodePollCursor(rawCursor: string): PollCursor | null {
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
      !POLL_VALIDATION_RULES.OBJECT_ID_REGEX.test(i)
    ) {
      return null;
    }

    return { createdAtMs: c, id: i.toLowerCase() };
  } catch {
    return null;
  }
}

const pollQuestionSchema = z
  .string({ error: 'Poll question is required' })
  .trim()
  .min(POLL_VALIDATION_RULES.QUESTION_MIN_LENGTH, 'Poll question is required')
  .max(
    POLL_VALIDATION_RULES.QUESTION_MAX_LENGTH,
    `Poll question must be at most ${POLL_VALIDATION_RULES.QUESTION_MAX_LENGTH} characters`,
  );

const pollOptionTextSchema = z
  .string({ error: 'Option text is required' })
  .trim()
  .min(POLL_VALIDATION_RULES.OPTION_TEXT_MIN_LENGTH, 'Option text cannot be empty')
  .max(
    POLL_VALIDATION_RULES.OPTION_TEXT_MAX_LENGTH,
    `Option text must be at most ${POLL_VALIDATION_RULES.OPTION_TEXT_MAX_LENGTH} characters`,
  );

const optionIdSchema = z
  .string({ error: 'Invalid option ID format' })
  .trim()
  .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid option ID format')
  .transform((value) => value.toLowerCase());

function addDuplicateOptionTextIssues(
  texts: ReadonlyArray<string>,
  ctx: z.RefinementCtx,
  buildPath: (index: number) => Array<string | number>,
): void {
  const seen = new Set<string>();
  texts.forEach((text, index) => {
    const normalized = text.trim().toLowerCase();
    if (seen.has(normalized)) {
      ctx.addIssue({
        code: 'custom',
        path: buildPath(index),
        message: 'Duplicate options are not allowed',
      });
      return;
    }
    seen.add(normalized);
  });
}

const createOptionsSchema = z
  .array(pollOptionTextSchema, { error: 'Poll options are required' })
  .min(
    POLL_VALIDATION_RULES.MIN_OPTIONS,
    `Poll must have at least ${POLL_VALIDATION_RULES.MIN_OPTIONS} options`,
  )
  .max(
    POLL_VALIDATION_RULES.MAX_OPTIONS,
    `Poll can have at most ${POLL_VALIDATION_RULES.MAX_OPTIONS} options`,
  )
  .superRefine((options, ctx) => {
    addDuplicateOptionTextIssues(options, ctx, (index) => [index]);
  });

const editOptionItemSchema = z.strictObject({
  id: optionIdSchema.optional(),
  text: pollOptionTextSchema,
});

const editOptionsSchema = z
  .array(editOptionItemSchema, { error: 'Poll options must be an array' })
  .min(
    POLL_VALIDATION_RULES.MIN_OPTIONS,
    `Poll must have at least ${POLL_VALIDATION_RULES.MIN_OPTIONS} options`,
  )
  .max(
    POLL_VALIDATION_RULES.MAX_OPTIONS,
    `Poll can have at most ${POLL_VALIDATION_RULES.MAX_OPTIONS} options`,
  )
  .superRefine((options, ctx) => {
    addDuplicateOptionTextIssues(
      options.map((option) => option.text),
      ctx,
      (index) => [index, 'text'],
    );

    const seenIds = new Set<string>();
    options.forEach((option, index) => {
      if (!option.id) {
        return;
      }
      if (seenIds.has(option.id)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: 'Duplicate option IDs are not allowed',
        });
        return;
      }
      seenIds.add(option.id);
    });
  });

export const createPollBodySchema = z.strictObject({
  question: pollQuestionSchema,
  options: createOptionsSchema,
});

export const editPollBodySchema = z
  .strictObject({
    question: pollQuestionSchema.optional(),
    options: editOptionsSchema.optional(),
  })
  .refine((data) => data.question !== undefined || data.options !== undefined, {
    message: 'Provide a question or options to update',
  });

export const roomPollsParamsSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid room ID format'),
});

export const roomPollItemParamsSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid room ID format'),
  pollId: z
    .string({ error: 'Poll ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid poll ID format'),
});

export const listRoomPollsQuerySchema = z.strictObject({
  status: z.enum(POLL_STATUSES, { error: 'Invalid poll status filter' }).optional(),
  limit: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) {
        return POLL_VALIDATION_RULES.DEFAULT_LIST_LIMIT;
      }
      if (typeof value !== 'string' && typeof value !== 'number') {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${POLL_VALIDATION_RULES.MAX_LIST_LIMIT}`,
        });
        return z.NEVER;
      }
      const trimmed = String(value).trim();
      if (!/^\d+$/.test(trimmed)) {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${POLL_VALIDATION_RULES.MAX_LIST_LIMIT}`,
        });
        return z.NEVER;
      }
      const parsed = Number(trimmed);
      if (
        !Number.isInteger(parsed) ||
        parsed < 1 ||
        parsed > POLL_VALIDATION_RULES.MAX_LIST_LIMIT
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `Limit must be an integer between 1 and ${POLL_VALIDATION_RULES.MAX_LIST_LIMIT}`,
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
      const decoded = decodePollCursor(raw);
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

export type CreatePollRequestDto = z.infer<typeof createPollBodySchema>;
export type EditPollRequestDto = z.infer<typeof editPollBodySchema>;
export type RoomPollsParamsDto = z.infer<typeof roomPollsParamsSchema>;
export type RoomPollItemParamsDto = z.infer<typeof roomPollItemParamsSchema>;
export type ListRoomPollsQueryDto = z.infer<typeof listRoomPollsQuerySchema>;
