import { useState } from 'react';
import { Button } from '@/components/atoms/Button';
import { EmptyState } from '@/components/molecules/EmptyState';
import { PageHeader } from '@/components/molecules/PageHeader';
import { parseApiError } from '@/features/auth/utils/apiError';
import { CreateRoomDialog } from '@/features/rooms/components/CreateRoomDialog';
import { JoinRoomDialog } from '@/features/rooms/components/JoinRoomDialog';
import { RoomList } from '@/features/rooms/components/RoomList';
import { useGetMyRoomsQuery } from '@/features/rooms/roomsApi';

export function RoomsPage() {
  const { data, isLoading, isFetching, isError, error, refetch } = useGetMyRoomsQuery();
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  const rooms = data?.data.rooms ?? [];
  const parsedError = isError
    ? parseApiError(error, 'Unable to load your rooms. Please try again.')
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        badge="Spaces"
        title="My Rooms"
        description="Create persistent rooms for your sessions, share joining codes with participants, or open rooms you have already joined."
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setJoinOpen(true)}>
              Join with code
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              Create room
            </Button>
          </>
        }
      />

      {isLoading ? (
        <div aria-label="Loading rooms" aria-busy="true" className="grid gap-4 sm:grid-cols-2">
          {[0, 1].map((key) => (
            <div
              key={key}
              className="h-52 animate-pulse rounded-card border border-line bg-surface p-5"
            >
              <div className="h-4 w-20 rounded bg-canvas" />
              <div className="mt-4 h-5 w-48 rounded bg-canvas" />
              <div className="mt-2 h-4 w-full rounded bg-canvas" />
              <div className="mt-8 h-8 w-full rounded bg-canvas" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <section
          role="alert"
          className="rounded-card border border-danger/30 bg-surface p-6 text-center shadow-xs"
        >
          <h2 className="text-base font-semibold text-ink">Unable to load rooms</h2>
          <p className="mt-1.5 text-sm text-ink-muted">{parsedError?.message}</p>
          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              {isFetching ? 'Retrying…' : 'Try again'}
            </Button>
          </div>
        </section>
      ) : rooms.length === 0 ? (
        <EmptyState
          title="No rooms yet"
          description="Create your first room to receive a unique joining code, or enter a code shared by a host to join an existing space."
          actions={
            <>
              <Button type="button" variant="primary" onClick={() => setCreateOpen(true)}>
                Create your first room
              </Button>
              <Button type="button" variant="outline" onClick={() => setJoinOpen(true)}>
                Join with code
              </Button>
            </>
          }
        />
      ) : (
        <RoomList rooms={rooms} />
      )}

      <CreateRoomDialog open={createOpen} onOpenChange={setCreateOpen} />
      <JoinRoomDialog open={joinOpen} onOpenChange={setJoinOpen} />
    </div>
  );
}
