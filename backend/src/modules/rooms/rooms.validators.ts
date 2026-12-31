import { z } from 'zod';

export const ROOM_VALIDATION_RULES = {
  NAME_MIN_LENGTH: 2,
  NAME_MAX_LENGTH: 80,
  DESCRIPTION_MAX_LENGTH: 400,
  CODE_PREFIX: 'VX-',
  CODE_RANDOM_LENGTH: 6,
  CODE_REGEX: /^VX-[A-Z0-9]{6}$/,
  OBJECT_ID_REGEX: /^[a-fA-F0-9]{24}$/,
} as const;

/**
 * Normalizes a user-submitted room code into canonical `VX-XXXXXX` form when prefixed cleanly.
 */
export function normalizeRoomCode(rawCode: string): string {
  const trimmedUpper = rawCode.trim().toUpperCase();
  const compactMatch = /^VX[\s-]*([A-Z0-9]{6})$/.exec(trimmedUpper);
  if (compactMatch?.[1]) {
    return `${ROOM_VALIDATION_RULES.CODE_PREFIX}${compactMatch[1]}`;
  }
  return trimmedUpper.replace(/\s+/g, '');
}

const roomNameSchema = z
  .string({ error: 'Room name is required' })
  .trim()
  .min(
    ROOM_VALIDATION_RULES.NAME_MIN_LENGTH,
    `Room name must be at least ${ROOM_VALIDATION_RULES.NAME_MIN_LENGTH} characters`,
  )
  .max(
    ROOM_VALIDATION_RULES.NAME_MAX_LENGTH,
    `Room name must be at most ${ROOM_VALIDATION_RULES.NAME_MAX_LENGTH} characters`,
  );

const roomDescriptionSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null) {
      return null;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (trimmed.length > ROOM_VALIDATION_RULES.DESCRIPTION_MAX_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Description must be at most ${ROOM_VALIDATION_RULES.DESCRIPTION_MAX_LENGTH} characters`,
      });
      return z.NEVER;
    }
    return trimmed;
  });

const roomCodeSchema = z
  .string({ error: 'Room code is required' })
  .transform((value) => normalizeRoomCode(value))
  .refine(
    (normalized) => ROOM_VALIDATION_RULES.CODE_REGEX.test(normalized),
    'Enter a valid room code (for example, VX-7K9P2M)',
  );

export const createRoomBodySchema = z.strictObject({
  name: roomNameSchema,
  description: roomDescriptionSchema,
});

export const joinRoomBodySchema = z.strictObject({
  code: roomCodeSchema,
});

export const roomIdParamsSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(ROOM_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid room ID format'),
});

export type CreateRoomRequestDto = z.infer<typeof createRoomBodySchema>;
export type JoinRoomRequestDto = z.infer<typeof joinRoomBodySchema>;
export type GetRoomParamsDto = z.infer<typeof roomIdParamsSchema>;
