import { z } from 'zod';
import { POLL_VALIDATION_RULES } from '../polls/polls.validators.js';

export const votePollItemParamsSchema = z.strictObject({
  roomId: z
    .string({ error: 'Room ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid room ID format'),
  pollId: z
    .string({ error: 'Poll ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid poll ID format'),
});

export const castVoteBodySchema = z.strictObject({
  optionId: z
    .string({ error: 'Option ID is required' })
    .trim()
    .regex(POLL_VALIDATION_RULES.OBJECT_ID_REGEX, 'Invalid option ID format')
    .transform((value) => value.toLowerCase()),
});

export type VotePollItemParamsDto = z.infer<typeof votePollItemParamsSchema>;
export type CastVoteRequestDto = z.infer<typeof castVoteBodySchema>;
