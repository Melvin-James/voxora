import { z } from 'zod';

export const CHAT_VALIDATION_RULES = {
  CONTENT_MIN_LENGTH: 1,
  CONTENT_MAX_LENGTH: 2000,
} as const;

export const chatMessageFormSchema = z.object({
  content: z
    .string()
    .trim()
    .min(CHAT_VALIDATION_RULES.CONTENT_MIN_LENGTH, 'Message cannot be empty')
    .max(
      CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH,
      `Message must be at most ${CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH} characters`,
    ),
});

export type ChatMessageFormValues = z.infer<typeof chatMessageFormSchema>;
