import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Dialog } from 'radix-ui';
import { useNavigate } from 'react-router';
import { Button } from '@/components/atoms/Button';
import { RoomCodeInput } from '@/components/atoms/RoomCodeInput';
import { FormField } from '@/components/molecules/FormField';
import { mapValidationErrorsToForm, parseApiError } from '@/features/auth/utils/apiError';
import { useJoinRoomMutation } from '@/features/rooms/roomsApi';
import {
  joinRoomFormSchema,
  type JoinRoomFormInput,
  type JoinRoomFormValues,
} from '@/features/rooms/validation/roomSchemas';
import { notifyError, notifyInfo, notifySuccess, TOAST_IDS } from '@/lib/toast';

export interface JoinRoomFormProps {
  initialCode?: string;
  onSuccess?: (roomId: string) => void;
  onCancel?: () => void;
}

export function JoinRoomForm({ initialCode = '', onSuccess, onCancel }: JoinRoomFormProps) {
  const navigate = useNavigate();
  const [joinRoomMutation, { isLoading }] = useJoinRoomMutation();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<JoinRoomFormInput, unknown, JoinRoomFormValues>({
    resolver: zodResolver(joinRoomFormSchema),
    mode: 'onTouched',
    reValidateMode: 'onChange',
    defaultValues: { code: initialCode },
  });

  useEffect(() => {
    if (initialCode) {
      setValue('code', initialCode);
    }
  }, [initialCode, setValue]);

  const isBusy = isSubmitting || isLoading;

  const onSubmit = async (values: JoinRoomFormValues) => {
    setFormError(null);
    try {
      const response = await joinRoomMutation({ code: values.code }).unwrap();
      const { room, alreadyMember } = response.data;

      if (alreadyMember) {
        notifyInfo(`You are already a member of "${room.name}".`, {
          id: TOAST_IDS.ROOM_ACTION,
        });
      } else {
        notifySuccess(`Joined "${room.name}".`, { id: TOAST_IDS.ROOM_ACTION });
      }

      if (onSuccess) {
        onSuccess(room.id);
      } else {
        void navigate(`/rooms/${room.id}`, { replace: true });
      }
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to join room. Please check the code.');
      if (mapValidationErrorsToForm(parsed, setError, ['code'])) {
        return;
      }

      if (
        parsed.status === 429 ||
        parsed.code === 'NETWORK_ERROR' ||
        parsed.code === 'TIMEOUT_ERROR' ||
        (parsed.status !== undefined && parsed.status >= 500)
      ) {
        notifyError(parsed.message, { id: TOAST_IDS.ROOM_ERROR });
        return;
      }

      setFormError(parsed.message);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
      {formError ? (
        <div
          role="alert"
          className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {formError}
        </div>
      ) : null}

      <FormField
        id="join-room-code"
        label="Room code"
        required
        hint="Enter the code shared by the room owner (e.g. VX-7K9P2M)."
        error={errors.code?.message}
      >
        <RoomCodeInput
          id="join-room-code"
          hasError={Boolean(errors.code)}
          aria-describedby={errors.code ? 'join-room-code-error' : 'join-room-code-hint'}
          onNormalizedChange={(val) => setValue('code', val, { shouldValidate: true })}
          {...register('code')}
        />
      </FormField>

      <div className="flex flex-wrap justify-end gap-2.5 pt-2">
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={isBusy}>
          {isBusy ? 'Joining room…' : 'Join room'}
        </Button>
      </div>
    </form>
  );
}

export interface JoinRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialCode?: string;
}

export function JoinRoomDialog({ open, onOpenChange, initialCode = '' }: JoinRoomDialogProps) {
  const navigate = useNavigate();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-card border border-line bg-surface p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-ink">Join a room</Dialog.Title>
          <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-ink-muted">
            Enter a Voxora room code to access the room.
          </Dialog.Description>
          <div className="mt-5">
            <JoinRoomForm
              initialCode={initialCode}
              onCancel={() => onOpenChange(false)}
              onSuccess={(roomId) => {
                onOpenChange(false);
                void navigate(`/rooms/${roomId}`);
              }}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
