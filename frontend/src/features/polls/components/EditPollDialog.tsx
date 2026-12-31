import { useCallback, useState } from 'react';
import { Dialog } from 'radix-ui';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { parseApiError, type ParsedApiError } from '@/features/auth/utils/apiError';
import { useEditDraftPollMutation } from '@/features/polls/pollsApi';
import type { PollFormValues } from '@/features/polls/validation/pollSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';
import type { Poll } from '@/types/api';
import { PollForm } from './PollForm';

export interface EditPollDialogProps {
  roomId: string;
  poll: Poll | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EditPollDialog({ roomId, poll, open, onOpenChange }: EditPollDialogProps) {
  const [editDraftPollMutation, { isLoading }] = useEditDraftPollMutation();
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
    if (!poll) {
      return;
    }

    setFormError(null);
    setServerError(null);

    try {
      await editDraftPollMutation({
        roomId,
        pollId: poll.id,
        question: values.question,
        options: values.options.map((option) => ({
          ...(option.optionId ? { id: option.optionId } : {}),
          text: option.text,
        })),
      }).unwrap();

      notifySuccess('Poll draft updated.', { id: TOAST_IDS.POLL_ACTION });
      closeImmediately();
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to update draft poll. Please try again.');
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
        open={open && Boolean(poll)}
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
            <Dialog.Title className="text-lg font-semibold text-ink">Edit draft poll</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-ink-muted">
              Update the question or choices before publishing. Options lock once published.
            </Dialog.Description>
            {poll ? (
              <div className="mt-5">
                <PollForm
                  key={`${poll.id}-${poll.updatedAt}`}
                  idPrefix={`edit-poll-${poll.id}`}
                  initialQuestion={poll.question}
                  initialOptions={poll.options.map((opt) => ({
                    optionId: opt.id,
                    text: opt.text,
                  }))}
                  submitLabel="Save changes"
                  isLoading={isLoading}
                  formError={formError}
                  serverError={serverError}
                  onDirtyChange={setIsDirty}
                  onSubmitValues={handleSubmitValues}
                  onCancel={requestClose}
                />
              </div>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard draft changes?"
        description="You have unsaved edits to this poll. Closing now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={closeImmediately}
      />
    </>
  );
}
