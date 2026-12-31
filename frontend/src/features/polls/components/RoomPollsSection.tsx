import { useState } from 'react';
import { Button } from '@/components/atoms/Button';
import { EmptyState } from '@/components/molecules/EmptyState';
import { parseApiError } from '@/features/auth/utils/apiError';
import { useGetRoomPollsQuery } from '@/features/polls/pollsApi';
import { useRoomPollSocket } from '@/features/polls/useRoomPollSocket';
import type { Poll, PollStatus } from '@/types/api';
import { CreatePollDialog } from './CreatePollDialog';
import { EditPollDialog } from './EditPollDialog';
import { PollList } from './PollList';

export interface RoomPollsSectionProps {
  roomId: string;
  isOwner: boolean;
}

type StatusFilter = 'all' | PollStatus;

const STATUS_TABS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'draft', label: 'Draft' },
  { value: 'closed', label: 'Closed' },
];

export function RoomPollsSection({ roomId, isOwner }: RoomPollsSectionProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingPoll, setEditingPoll] = useState<Poll | null>(null);

  useRoomPollSocket({ roomId, enabled: Boolean(roomId) });

  const queryArg =
    statusFilter === 'all'
      ? { roomId, limit: 20, ...(cursor ? { cursor } : {}) }
      : { roomId, status: statusFilter, limit: 20, ...(cursor ? { cursor } : {}) };

  const { data, isLoading, isFetching, isError, error, refetch } = useGetRoomPollsQuery(queryArg);

  const polls = data?.data.polls ?? [];
  const pagination = data?.data.pagination;

  const handleSelectFilter = (nextFilter: StatusFilter) => {
    setStatusFilter(nextFilter);
    setCursor(undefined);
  };

  const emptyTitle =
    statusFilter === 'all' ? 'No polls in this room yet' : `No ${statusFilter} polls`;
  const emptyDescription = isOwner
    ? statusFilter === 'all'
      ? 'Create a draft poll to prepare questions and options for your room.'
      : `There are currently no ${statusFilter} polls in this room.`
    : statusFilter === 'all'
      ? 'The room owner has not added any polls yet.'
      : `There are currently no ${statusFilter} polls to display.`;

  return (
    <section aria-labelledby="room-polls-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="room-polls-heading" className="text-lg font-semibold text-ink">
            Room Polls
          </h2>
          <p className="text-sm text-ink-muted">
            {isOwner
              ? 'Create draft polls, refine choices, publish live questions, or close finished polls.'
              : 'View polls published and archived by the room owner.'}
          </p>
        </div>

        {isOwner ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => setCreateDialogOpen(true)}
          >
            Create poll
          </Button>
        ) : null}
      </div>

      <div role="group" aria-label="Filter polls by status" className="flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => {
          const isSelected = statusFilter === tab.value;
          return (
            <Button
              key={tab.value}
              type="button"
              variant={isSelected ? 'primary' : 'outline'}
              size="sm"
              aria-pressed={isSelected}
              onClick={() => handleSelectFilter(tab.value)}
            >
              {tab.label}
            </Button>
          );
        })}
      </div>

      {isLoading ? (
        <div aria-label="Loading polls" className="space-y-3">
          <div className="h-32 animate-pulse rounded-card border border-line bg-surface p-5" />
          <div className="h-32 animate-pulse rounded-card border border-line bg-surface p-5" />
        </div>
      ) : isError ? (
        <div
          role="alert"
          className="rounded-card border border-danger/30 bg-danger/10 p-6 text-center"
        >
          <p className="text-sm font-medium text-danger">Unable to load room polls</p>
          <p className="mt-1 text-sm text-ink-muted">
            {parseApiError(error, 'An error occurred while loading polls.').message}
          </p>
          <div className="mt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              {isFetching ? 'Retrying…' : 'Try again'}
            </Button>
          </div>
        </div>
      ) : polls.length === 0 ? (
        <EmptyState
          title={emptyTitle}
          description={emptyDescription}
          actions={
            isOwner && statusFilter === 'all' ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setCreateDialogOpen(true)}
              >
                Create your first poll
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <PollList
            roomId={roomId}
            polls={polls}
            isOwner={isOwner}
            onEditDraft={(poll) => setEditingPoll(poll)}
          />

          {pagination?.hasMore && pagination.nextCursor ? (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={() => setCursor(pagination.nextCursor ?? undefined)}
              >
                {isFetching ? 'Loading…' : 'Load more polls'}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {isOwner ? (
        <>
          <CreatePollDialog
            roomId={roomId}
            open={createDialogOpen}
            onOpenChange={setCreateDialogOpen}
          />
          <EditPollDialog
            roomId={roomId}
            poll={editingPoll}
            open={Boolean(editingPoll)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                setEditingPoll(null);
              }
            }}
          />
        </>
      ) : null}
    </section>
  );
}
