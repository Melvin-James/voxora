import { useCallback, useState } from 'react';
import { Dialog } from 'radix-ui';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { parseApiError, type ParsedApiError } from '@/features/auth/utils/apiError';
import { useCreatePollMutation } from '@/features/polls/pollsApi';
import type { PollFormValues } from '@/features/polls/validation/pollSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';
import { PollForm } from './PollForm';

export interface CreatePollDialogProps {
  roomId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreatePollDialog({ roomId, open, onOpenChange }: CreatePollDialogProps) {
  const [createPollMutation, { isLoading }] = useCreatePollMutation();
  const [isDirty, setIsDirty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<ParsedApiError | null>(null);

  const closeImmediately = useCallback(() => {
    setIsDirty(false);
    setDiscardOpen(false);
    setFormError(null);
    setServerError(null);
    onOpenChange(false);
  }, [onOpenChange]);

  const requestClose = useCallback(() => {
    if (isLoading) {
      return;
    }
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    closeImmediately();
  }, [closeImmediately, isDirty, isLoading]);

  const handleSubmitValues = async (values: PollFormValues) => {
    setFormError(null);
    setServerError(null);

    try {
      await createPollMutation({
        roomId,
        question: values.question,
        options: values.options.map((option) => option.text),
      }).unwrap();

      notifySuccess('Poll draft created.', { id: TOAST_IDS.POLL_ACTION });
      closeImmediately();
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to create poll. Please try again.');
      if (parsed.fieldErrors.length > 0) {
        setServerError(parsed);
        return;
      }

      if (
        parsed.status === 429 ||
        parsed.code === 'NETWORK_ERROR' ||
        parsed.code === 'TIMEOUT_ERROR' ||
        (parsed.status !== undefined && parsed.status >= 500)
      ) {
        notifyError(parsed.message, { id: TOAST_IDS.POLL_ERROR });
        return;
      }

      setFormError(parsed.message);
    }
  };

  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            requestClose();
            return;
          }
          onOpenChange(true);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[1px]" />
          <Dialog.Content
            onInteractOutside={(event) => {
              if (isDirty) {
                event.preventDefault();
                setDiscardOpen(true);
              }
            }}
            onEscapeKeyDown={(event) => {
              if (isDirty) {
                event.preventDefault();
                setDiscardOpen(true);
              }
            }}
            className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-card border border-line bg-surface p-6 shadow-xl"
          >
            <Dialog.Title className="text-lg font-semibold text-ink">Create poll</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-ink-muted">
              New polls start as drafts so you can review and edit them before publishing to room
              members.
            </Dialog.Description>
            <div className="mt-5">
              <PollForm
                idPrefix="create-poll"
                submitLabel="Create draft"
                isLoading={isLoading}
                formError={formError}
                serverError={serverError}
                onDirtyChange={setIsDirty}
                onSubmitValues={handleSubmitValues}
                onCancel={requestClose}
              />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard new poll?"
        description="You have unsaved poll changes. Closing now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={closeImmediately}
      />
    </>
  );
}
