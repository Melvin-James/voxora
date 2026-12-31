import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { FormField } from '@/components/molecules/FormField';
import type { ParsedApiError } from '@/features/auth/utils/apiError';
import {
  POLL_VALIDATION_RULES,
  pollFormSchema,
  type PollFormValues,
  type PollOptionInputValue,
} from '@/features/polls/validation/pollSchemas';
import { PollOptionField } from './PollOptionField';

export interface PollFormProps {
  idPrefix?: string;
  initialQuestion?: string;
  initialOptions?: ReadonlyArray<PollOptionInputValue>;
  submitLabel?: string;
  isLoading?: boolean;
  formError?: string | null;
  serverError?: ParsedApiError | null;
  onDirtyChange?: (isDirty: boolean) => void;
  onSubmitValues: (values: PollFormValues) => Promise<void>;
  onCancel?: () => void;
}

const DEFAULT_OPTIONS: PollOptionInputValue[] = [{ text: '' }, { text: '' }];

export function PollForm({
  idPrefix = 'poll-form',
  initialQuestion = '',
  initialOptions,
  submitLabel = 'Save draft',
  isLoading = false,
  formError = null,
  serverError = null,
  onDirtyChange,
  onSubmitValues,
  onCancel,
}: PollFormProps) {
  const defaultOptions =
    initialOptions && initialOptions.length >= POLL_VALIDATION_RULES.MIN_OPTIONS
      ? initialOptions.map((opt) => ({
          ...(opt.optionId ? { optionId: opt.optionId } : {}),
          text: opt.text,
        }))
      : DEFAULT_OPTIONS;

  const {
    control,
    register,
    handleSubmit,
    setError,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<PollFormValues>({
    resolver: zodResolver(pollFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: {
      question: initialQuestion,
      options: defaultOptions,
    },
  });

  const { fields, append, remove } = useFieldArray({
    control,
    name: 'options',
  });

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!serverError) {
      return;
    }

    for (const item of serverError.fieldErrors) {
      if (item.field === 'question') {
        setError('question', { type: 'server', message: item.message });
        continue;
      }

      const indexedMatch = /^options\.(\d+)(?:\.(text|id))?$/.exec(item.field);
      if (indexedMatch?.[1]) {
        const index = Number(indexedMatch[1]);
        if (index >= 0 && index < fields.length) {
          setError(`options.${index}.text`, { type: 'server', message: item.message });
          continue;
        }
      }

      if (item.field === 'options') {
        setError('options', { type: 'server', message: item.message });
      }
    }
  }, [serverError, fields.length, setError]);

  const isBusy = isSubmitting || isLoading;
  const questionId = `${idPrefix}-question`;
  const optionsArrayError =
    errors.options?.root?.message ??
    (typeof errors.options?.message === 'string' ? errors.options.message : undefined);

  const handleValidSubmit = async (values: PollFormValues) => {
    const optionsWithPreservedIds = values.options.map((opt, idx) => {
      const preservedId = fields[idx]?.optionId ?? opt.optionId;
      return {
        ...(preservedId ? { optionId: preservedId } : {}),
        text: opt.text,
      };
    });

    await onSubmitValues({
      question: values.question,
      options: optionsWithPreservedIds,
    });
  };

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(handleValidSubmit)(event)}
      className="space-y-4"
    >
      {formError ? (
        <div
          role="alert"
          className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {formError}
        </div>
      ) : null}

      <FormField
        id={questionId}
        label="Question"
        required
        hint={`Up to ${POLL_VALIDATION_RULES.QUESTION_MAX_LENGTH} characters.`}
        error={errors.question?.message}
      >
        <Input
          id={questionId}
          type="text"
          placeholder="e.g. Which deployment window works best for the team?"
          hasError={Boolean(errors.question)}
          disabled={isBusy}
          aria-describedby={errors.question ? `${questionId}-error` : `${questionId}-hint`}
          {...register('question')}
        />
      </FormField>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-ink">
              Options ({fields.length}/{POLL_VALIDATION_RULES.MAX_OPTIONS})
            </p>
            <p className="text-xs text-ink-muted">
              Add between {POLL_VALIDATION_RULES.MIN_OPTIONS} and{' '}
              {POLL_VALIDATION_RULES.MAX_OPTIONS} distinct choices.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy || fields.length >= POLL_VALIDATION_RULES.MAX_OPTIONS}
            onClick={() => append({ text: '' })}
          >
            Add option
          </Button>
        </div>

        {optionsArrayError ? (
          <p role="alert" className="text-xs font-medium text-danger">
            {optionsArrayError}
          </p>
        ) : null}

        <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
          {fields.map((field, index) => (
            <PollOptionField
              key={field.id}
              id={`${idPrefix}-option-${index}`}
              index={index}
              canRemove={fields.length > POLL_VALIDATION_RULES.MIN_OPTIONS}
              disabled={isBusy}
              error={errors.options?.[index]?.text?.message}
              onRemove={() => {
                if (fields.length > POLL_VALIDATION_RULES.MIN_OPTIONS) {
                  remove(index);
                }
              }}
              inputProps={register(`options.${index}.text`)}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" variant="primary" size="sm" disabled={isBusy}>
          {isBusy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
