import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { FormField } from '@/components/molecules/FormField';
import type { ParsedApiError } from '@/features/auth/utils/apiError';
import { mapValidationErrorsToForm } from '@/features/auth/utils/apiError';
import {
  createRoomFormSchema,
  type CreateRoomFormValues,
} from '@/features/rooms/validation/roomSchemas';

export interface RoomFormProps {
  idPrefix?: string;
  submitLabel?: string;
  isLoading?: boolean;
  formError?: string | null;
  serverError?: ParsedApiError | null;
  onSubmitValues: (values: CreateRoomFormValues) => Promise<void>;
  onCancel?: () => void;
}

export function RoomForm({
  idPrefix = 'create-room',
  submitLabel = 'Create room',
  isLoading = false,
  formError = null,
  serverError = null,
  onSubmitValues,
  onCancel,
}: RoomFormProps) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateRoomFormValues>({
    resolver: zodResolver(createRoomFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: {
      name: '',
      description: '',
    },
  });

  useEffect(() => {
    if (serverError) {
      mapValidationErrorsToForm(serverError, setError, ['name', 'description']);
    }
  }, [serverError, setError]);

  const isBusy = isSubmitting || isLoading;
  const nameId = `${idPrefix}-name`;
  const descId = `${idPrefix}-description`;

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(onSubmitValues)(event)}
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
        id={nameId}
        label="Room name"
        required
        hint="2–80 characters visible to participants."
        error={errors.name?.message}
      >
        <Input
          id={nameId}
          type="text"
          placeholder="e.g. Product All-Hands Q&A"
          hasError={Boolean(errors.name)}
          aria-describedby={errors.name ? `${nameId}-error` : `${nameId}-hint`}
          {...register('name')}
        />
      </FormField>

      <FormField
        id={descId}
        label="Description"
        hint="Optional context for members (up to 400 characters)."
        error={errors.description?.message}
      >
        <textarea
          id={descId}
          rows={3}
          placeholder="Agenda, topic, or guidelines…"
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? `${descId}-error` : `${descId}-hint`}
          className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 transition-colors hover:border-ink-muted/50 focus-visible:border-brand focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:bg-canvas disabled:opacity-60"
          {...register('description')}
        />
      </FormField>

      <div className="flex flex-wrap justify-end gap-2.5 pt-2">
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={isBusy}>
          {isBusy ? 'Creating room…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
