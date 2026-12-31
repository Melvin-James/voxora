import { useState } from 'react';
import { Dialog } from 'radix-ui';
import { useNavigate } from 'react-router';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { parseApiError, type ParsedApiError } from '@/features/auth/utils/apiError';
import { useCreateRoomMutation } from '@/features/rooms/roomsApi';
import { buildRoomJoinLink, copyToClipboard } from '@/features/rooms/utils/clipboard';
import type { CreateRoomFormValues } from '@/features/rooms/validation/roomSchemas';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';
import type { RoomDetail } from '@/types/api';
import { RoomForm } from './RoomForm';

export interface CreateRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateRoomDialog({ open, onOpenChange }: CreateRoomDialogProps) {
  const navigate = useNavigate();
  const [createRoomMutation, { isLoading }] = useCreateRoomMutation();
  const [createdRoom, setCreatedRoom] = useState<RoomDetail | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<ParsedApiError | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isLoading) {
      if (!nextOpen) {
        setCreatedRoom(null);
        setFormError(null);
        setServerError(null);
      }
      onOpenChange(nextOpen);
    }
  };

  const handleSubmitValues = async (values: CreateRoomFormValues) => {
    setFormError(null);
    setServerError(null);

    try {
      const response = await createRoomMutation({
        name: values.name,
        description: values.description?.trim() ? values.description.trim() : null,
      }).unwrap();

      setCreatedRoom(response.data);
      notifySuccess(`Room "${response.data.name}" created.`, { id: TOAST_IDS.ROOM_ACTION });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to create room. Please try again.');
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
        notifyError(parsed.message, { id: TOAST_IDS.ROOM_ERROR });
        return;
      }

      setFormError(parsed.message);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-card border border-line bg-surface p-6 shadow-xl">
          {createdRoom ? (
            <div>
              <Badge tone="success">Room created</Badge>
              <Dialog.Title className="mt-3 text-lg font-semibold text-ink">
                {createdRoom.name}
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                Share this unique room code or invite link so participants can join your room.
              </Dialog.Description>

              <div className="mt-4 rounded-card border border-line bg-canvas p-4 text-center">
                <p className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                  Joining code
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tracking-widest text-ink">
                  {createdRoom.code}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(createdRoom.code, `Copied room code ${createdRoom.code}`)
                  }
                >
                  Copy code
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(buildRoomJoinLink(createdRoom.code), 'Copied invite link')
                  }
                >
                  Copy invite link
                </Button>
              </div>

              <div className="mt-6 flex flex-wrap justify-end gap-2.5 border-t border-line pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleOpenChange(false)}
                >
                  Done
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const targetId = createdRoom.id;
                    handleOpenChange(false);
                    void navigate(`/rooms/${targetId}`);
                  }}
                >
                  Open room
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Dialog.Title className="text-lg font-semibold text-ink">Create a room</Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                Set up a dedicated space for polls and group discussion. You will automatically be
                assigned as the room owner.
              </Dialog.Description>
              <div className="mt-5">
                <RoomForm
                  isLoading={isLoading}
                  formError={formError}
                  serverError={serverError}
                  onSubmitValues={handleSubmitValues}
                  onCancel={() => handleOpenChange(false)}
                />
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
