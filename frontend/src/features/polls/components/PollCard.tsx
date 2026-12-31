import { useState } from 'react';
import { Button } from '@/components/atoms/Button';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { parseApiError } from '@/features/auth/utils/apiError';
import { useClosePollMutation, usePublishPollMutation } from '@/features/polls/pollsApi';
import { notifyError, notifySuccess, TOAST_IDS } from '@/lib/toast';
import type { Poll } from '@/types/api';
import { PollStatusBadge } from './PollStatusBadge';
import { PollVotingPanel } from './PollVotingPanel';

export interface PollCardProps {
  roomId: string;
  poll: Poll;
  isOwner: boolean;
  onEditDraft?: (poll: Poll) => void;
}

function formatPollTimestamp(isoString: string): string {
  return new Date(isoString).toLocaleString();
}

export function PollCard({ roomId, poll, isOwner, onEditDraft }: PollCardProps) {
  const [publishPollMutation, { isLoading: isPublishing }] = usePublishPollMutation();
  const [closePollMutation, { isLoading: isClosing }] = useClosePollMutation();
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);

  const isMutating = isPublishing || isClosing;

  const handleConfirmPublish = async () => {
    try {
      await publishPollMutation({ roomId, pollId: poll.id }).unwrap();
      setPublishConfirmOpen(false);
      notifySuccess('Poll is now active.', { id: TOAST_IDS.POLL_ACTION });
    } catch (error) {
      setPublishConfirmOpen(false);
      const parsed = parseApiError(error, 'Unable to publish poll. Please try again.');
      notifyError(parsed.message, { id: TOAST_IDS.POLL_ERROR });
    }
  };

  const handleConfirmClose = async () => {
    try {
      await closePollMutation({ roomId, pollId: poll.id }).unwrap();
      setCloseConfirmOpen(false);
      notifySuccess('Poll has been closed.', { id: TOAST_IDS.POLL_ACTION });
    } catch (error) {
      setCloseConfirmOpen(false);
      const parsed = parseApiError(error, 'Unable to close poll. Please try again.');
      notifyError(parsed.message, { id: TOAST_IDS.POLL_ERROR });
    }
  };

  return (
    <article
      aria-labelledby={`poll-question-${poll.id}`}
      className="rounded-card border border-line bg-surface p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <PollStatusBadge status={poll.status} />
            <span className="text-xs text-ink-muted">Created by {poll.createdBy.displayName}</span>
          </div>
          <h3 id={`poll-question-${poll.id}`} className="text-base font-semibold text-ink">
            {poll.question}
          </h3>
        </div>

        {isOwner ? (
          <div className="flex flex-wrap items-center gap-2">
            {poll.status === 'draft' ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => onEditDraft?.(poll)}
                >
                  Edit draft
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => setPublishConfirmOpen(true)}
                >
                  Publish poll
                </Button>
              </>
            ) : null}

            {poll.status === 'active' ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={isMutating}
                onClick={() => setCloseConfirmOpen(true)}
              >
                Close poll
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {poll.status === 'draft' ? (
        <ol className="mt-4 space-y-2" aria-label="Poll options">
          {poll.options.map((option, index) => (
            <li
              key={option.id}
              className="flex items-center gap-3 rounded-control border border-line bg-canvas px-3.5 py-2.5 text-sm text-ink"
            >
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-xs font-medium text-ink-muted">
                {index + 1}
              </span>
              <span>{option.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <PollVotingPanel roomId={roomId} poll={poll} isOwner={isOwner} />
      )}

      <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-3 text-xs text-ink-muted">
        <div className="flex items-center gap-1.5">
          <dt>Created:</dt>
          <dd>{formatPollTimestamp(poll.createdAt)}</dd>
        </div>
        {poll.publishedAt ? (
          <div className="flex items-center gap-1.5">
            <dt>Published:</dt>
            <dd>{formatPollTimestamp(poll.publishedAt)}</dd>
          </div>
        ) : null}
        {poll.closedAt ? (
          <div className="flex items-center gap-1.5">
            <dt>Closed:</dt>
            <dd>{formatPollTimestamp(poll.closedAt)}</dd>
          </div>
        ) : null}
      </dl>

      {isOwner ? (
        <>
          <ConfirmDialog
            open={publishConfirmOpen}
            onOpenChange={setPublishConfirmOpen}
            title="Publish this poll?"
            description="Once published, the question and options are locked and cannot be edited."
            confirmLabel="Publish poll"
            isLoading={isPublishing}
            onConfirm={handleConfirmPublish}
          />
          <ConfirmDialog
            open={closeConfirmOpen}
            onOpenChange={setCloseConfirmOpen}
            title="Close this active poll?"
            description="Closing a poll is final. Closed polls cannot be edited or reopened."
            confirmLabel="Close poll"
            isLoading={isClosing}
            onConfirm={handleConfirmClose}
          />
        </>
      ) : null}
    </article>
  );
}
