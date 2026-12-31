import { z } from 'zod';

export const ROOM_VALIDATION_RULES = {
  NAME_MIN_LENGTH: 2,
  NAME_MAX_LENGTH: 80,
  DESCRIPTION_MAX_LENGTH: 400,
  CODE_PREFIX: 'VX-',
  CODE_REGEX: /^VX-[A-Z0-9]{6}$/,
} as const;

export function normalizeRoomCode(rawCode: string): string {
  const trimmedUpper = rawCode.trim().toUpperCase();
  const compactMatch = /^VX[\s-]*([A-Z0-9]{6})$/.exec(trimmedUpper);
  if (compactMatch?.[1]) {
    return `${ROOM_VALIDATION_RULES.CODE_PREFIX}${compactMatch[1]}`;
  }
  return trimmedUpper.replace(/\s+/g, '');
}

export const createRoomFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(
      ROOM_VALIDATION_RULES.NAME_MIN_LENGTH,
      `Room name must be at least ${ROOM_VALIDATION_RULES.NAME_MIN_LENGTH} characters`,
    )
    .max(
      ROOM_VALIDATION_RULES.NAME_MAX_LENGTH,
      `Room name must be at most ${ROOM_VALIDATION_RULES.NAME_MAX_LENGTH} characters`,
    ),
  description: z
    .string()
    .trim()
    .max(
      ROOM_VALIDATION_RULES.DESCRIPTION_MAX_LENGTH,
      `Description must be at most ${ROOM_VALIDATION_RULES.DESCRIPTION_MAX_LENGTH} characters`,
    )
    .optional(),
});

export const joinRoomFormSchema = z.object({
  code: z
    .string()
    .transform((value) => normalizeRoomCode(value))
    .refine(
      (normalized) => ROOM_VALIDATION_RULES.CODE_REGEX.test(normalized),
      'Enter a valid room code (for example, VX-7K9P2M)',
    ),
});

export type CreateRoomFormValues = z.infer<typeof createRoomFormSchema>;
export type JoinRoomFormValues = z.infer<typeof joinRoomFormSchema>;
export type JoinRoomFormInput = z.input<typeof joinRoomFormSchema>;
