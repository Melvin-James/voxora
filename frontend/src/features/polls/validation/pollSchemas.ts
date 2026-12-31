import { z } from 'zod';

export const POLL_VALIDATION_RULES = {
  QUESTION_MIN_LENGTH: 1,
  QUESTION_MAX_LENGTH: 200,
  OPTION_TEXT_MIN_LENGTH: 1,
  OPTION_TEXT_MAX_LENGTH: 100,
  MIN_OPTIONS: 2,
  MAX_OPTIONS: 10,
} as const;

export const pollOptionInputSchema = z.object({
  optionId: z.string().optional(),
  text: z
    .string()
    .trim()
    .min(POLL_VALIDATION_RULES.OPTION_TEXT_MIN_LENGTH, 'Option text cannot be empty')
    .max(
      POLL_VALIDATION_RULES.OPTION_TEXT_MAX_LENGTH,
      `Option text must be at most ${POLL_VALIDATION_RULES.OPTION_TEXT_MAX_LENGTH} characters`,
    ),
});

export const pollFormSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(POLL_VALIDATION_RULES.QUESTION_MIN_LENGTH, 'Poll question is required')
      .max(
        POLL_VALIDATION_RULES.QUESTION_MAX_LENGTH,
        `Poll question must be at most ${POLL_VALIDATION_RULES.QUESTION_MAX_LENGTH} characters`,
      ),
    options: z
      .array(pollOptionInputSchema)
      .min(
        POLL_VALIDATION_RULES.MIN_OPTIONS,
        `Poll must have at least ${POLL_VALIDATION_RULES.MIN_OPTIONS} options`,
      )
      .max(
        POLL_VALIDATION_RULES.MAX_OPTIONS,
        `Poll can have at most ${POLL_VALIDATION_RULES.MAX_OPTIONS} options`,
      ),
  })
  .superRefine((values, ctx) => {
    const seen = new Set<string>();
    values.options.forEach((option, index) => {
      const normalized = option.text.trim().toLowerCase();
      if (!normalized) {
        return;
      }
      if (seen.has(normalized)) {
        ctx.addIssue({
          code: 'custom',
          path: ['options', index, 'text'],
          message: 'Duplicate options are not allowed',
        });
        return;
      }
      seen.add(normalized);
    });
  });

export type PollOptionInputValue = z.infer<typeof pollOptionInputSchema>;
export type PollFormValues = z.infer<typeof pollFormSchema>;

export const castVoteFormSchema = z.object({
  optionId: z.string().trim().min(1, 'Select an option before submitting your vote'),
});

export type CastVoteFormValues = z.infer<typeof castVoteFormSchema>;
