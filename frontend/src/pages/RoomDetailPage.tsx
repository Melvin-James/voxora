import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAppDispatch } from '@/app/store/hooks';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { PageHeader } from '@/components/molecules/PageHeader';
import { parseApiError } from '@/features/auth/utils/apiError';
import { ChatPanel } from '@/features/chat/components/ChatPanel';
import { RoomPollsSection } from '@/features/polls/components/RoomPollsSection';
import { roomsApi, useGetRoomDetailsQuery, useLeaveRoomMutation } from '@/features/rooms/roomsApi';
import { buildRoomJoinLink, copyToClipboard } from '@/features/rooms/utils/clipboard';
import { useRoomSocketSubscription } from '@/hooks/useRoomSocketSubscription';
import { notifyError, notifyInfo, notifySuccess, TOAST_IDS } from '@/lib/toast';

export function RoomDetailPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [hasLeft, setHasLeft] = useState(false);
  const leftRoomIdRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (leftRoomIdRef.current) {
        dispatch(roomsApi.util.invalidateTags([{ type: 'Rooms', id: leftRoomIdRef.current }]));
      }
    };
  }, [dispatch]);

  const { data, isLoading, isFetching, isError, error, refetch } = useGetRoomDetailsQuery(
    roomId ?? '',
    {
      skip: !roomId || hasLeft,
    },
  );
  const [leaveRoomMutation, { isLoading: isLeaving }] = useLeaveRoomMutation();

  const room = data?.data ?? null;

  useRoomSocketSubscription({
    roomId,
    enabled: Boolean(roomId && room && !hasLeft),
    onAccessDenied: () => {
      void refetch();
    },
  });

  if (!roomId) {
    return (
      <section className="rounded-card border border-line bg-surface p-6 text-center shadow-xs">
        <h1 className="text-lg font-semibold text-ink">Room not specified</h1>
        <div className="mt-4">
          <Button asChild variant="outline" size="sm">
            <Link to="/rooms">Back to My Rooms</Link>
          </Button>
        </div>
      </section>
    );
  }

  if (isLoading) {
    return (
      <div aria-label="Loading room details" aria-busy="true" className="space-y-6">
        <div className="h-44 animate-pulse rounded-card border border-line bg-surface p-6" />
        <div className="h-40 animate-pulse rounded-card border border-line bg-surface p-6" />
      </div>
    );
  }

  if (isError || !room) {
    const parsed = parseApiError(error, 'Unable to load this room.');
    return (
      <section
        role="alert"
        className="rounded-card border border-danger/30 bg-surface p-6 text-center shadow-xs sm:p-8"
      >
        <Badge tone="danger">Unavailable</Badge>
        <h1 className="mt-3 text-xl font-semibold text-ink">Unable to access room</h1>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">{parsed.message}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <Button asChild variant="outline" size="sm">
            <Link to="/rooms">Back to My Rooms</Link>
          </Button>
          {parsed.status !== 403 && parsed.status !== 400 && parsed.status !== 404 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              {isFetching ? 'Retrying…' : 'Try again'}
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  const isOwner = room.role === 'owner';
  const ownerBlockedFromLeaving = isOwner && room.memberCount > 1;
  const memberLabel = room.memberCount === 1 ? '1 member' : `${room.memberCount} members`;

  const handleLeaveConfirm = async () => {
    try {
      const response = await leaveRoomMutation(room.id).unwrap();
      leftRoomIdRef.current = room.id;
      setHasLeft(true);
      setLeaveConfirmOpen(false);
      if (response.data.deletedRoom) {
        notifyInfo(`Left and deleted empty room "${room.name}".`, {
          id: TOAST_IDS.ROOM_ACTION,
        });
      } else {
        notifySuccess(`You left "${room.name}".`, { id: TOAST_IDS.ROOM_ACTION });
      }
      void navigate('/rooms', { replace: true });
    } catch (err) {
      const parsed = parseApiError(err, 'Unable to leave room. Please try again.');
      notifyError(parsed.message, { id: TOAST_IDS.ROOM_ERROR });
      setLeaveConfirmOpen(false);
      if (parsed.code === 'ROOM_OWNER_CANNOT_LEAVE') {
        void refetch();
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <Link to="/rooms" className="text-sm font-medium text-brand hover:underline">
          ← Back to My Rooms
        </Link>
      </div>

      <PageHeader
        badge={isOwner ? 'Owner' : 'Member'}
        badgeTone={isOwner ? 'brand' : 'neutral'}
        title={room.name}
        description={room.description ?? 'No description added for this room.'}
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copyToClipboard(room.code, `Copied room code ${room.code}`)}
            >
              Copy code
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void copyToClipboard(buildRoomJoinLink(room.code), 'Copied invite link')
              }
            >
              Copy invite link
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-5 shadow-xs">
          <h2 className="text-base font-semibold text-ink">Room Information</h2>
          <dl className="mt-4 space-y-2.5 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Joining code</dt>
              <dd className="font-mono font-semibold text-ink">{room.code}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Owner</dt>
              <dd className="font-medium text-ink">{room.owner.displayName}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Your role</dt>
              <dd>
                <Badge tone={isOwner ? 'brand' : 'neutral'}>{isOwner ? 'Owner' : 'Member'}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Membership</dt>
              <dd className="font-medium text-ink">{memberLabel}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted">Created</dt>
              <dd className="text-ink">{new Date(room.createdAt).toLocaleDateString()}</dd>
            </div>
          </dl>
        </section>

        <section className="flex flex-col justify-between rounded-card border border-line bg-surface p-5 shadow-xs">
          <div>
            <h2 className="text-base font-semibold text-ink">Membership &amp; Access</h2>
            {ownerBlockedFromLeaving ? (
              <div
                role="status"
                className="mt-3 rounded-control border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-sm text-ink"
              >
                Owners cannot leave while other members remain in the room.
              </div>
            ) : isOwner ? (
              <p className="mt-3 text-sm leading-relaxed text-ink-muted">
                You are the sole member of this room. Leaving now will permanently delete this room
                and invalidate its joining code.
              </p>
            ) : (
              <p className="mt-3 text-sm leading-relaxed text-ink-muted">
                You have member access to this room. You can leave at any time and rejoin later if
                you still have the room code.
              </p>
            )}
          </div>

          <div className="mt-5 flex justify-end border-t border-line pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={ownerBlockedFromLeaving || isLeaving}
              className="border-danger/40 text-danger hover:bg-danger/10"
              onClick={() => setLeaveConfirmOpen(true)}
            >
              {isOwner && !ownerBlockedFromLeaving ? 'Leave & delete room' : 'Leave room'}
            </Button>
          </div>
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        <div className="min-w-0 lg:col-span-7">
          <RoomPollsSection roomId={room.id} isOwner={isOwner} />
        </div>
        <div className="min-w-0 lg:col-span-5">
          <ChatPanel key={room.id} roomId={room.id} />
        </div>
      </div>

      <ConfirmDialog
        open={leaveConfirmOpen}
        onOpenChange={setLeaveConfirmOpen}
        title={isOwner ? 'Leave and delete room?' : 'Leave this room?'}
        description={
          isOwner
            ? `Leaving "${room.name}" while no other members remain will permanently delete the room.`
            : `You will lose access to "${room.name}" unless you rejoin with its room code.`
        }
        confirmLabel={isOwner ? 'Leave & delete room' : 'Leave room'}
        isLoading={isLeaving}
        onConfirm={handleLeaveConfirm}
      />
    </div>
  );
}
