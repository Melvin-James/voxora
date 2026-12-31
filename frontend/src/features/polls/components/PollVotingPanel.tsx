import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Button } from '@/components/atoms/Button';
import { parseApiError } from '@/features/auth/utils/apiError';
import { useCastVoteMutation, useGetPollResultsQuery } from '@/features/polls/pollsApi';
import {
  castVoteFormSchema,
  type CastVoteFormValues,
} from '@/features/polls/validation/pollSchemas';
import { notifyError, notifyInfo, notifySuccess, TOAST_IDS } from '@/lib/toast';
import type { Poll } from '@/types/api';
import { PollOptionSelector } from './PollOptionSelector';
import { PollResults } from './PollResults';

export interface PollVotingPanelProps {
  roomId: string;
  poll: Poll;
  isOwner: boolean;
}

export function PollVotingPanel({ roomId, poll, isOwner }: PollVotingPanelProps) {
  const { data, isLoading, isError, error, refetch, isFetching } = useGetPollResultsQuery(
    { roomId, pollId: poll.id },
    { skip: poll.status === 'draft' },
  );

  const [castVoteMutation, { isLoading: isSubmittingVote }] = useCastVoteMutation();

  const {
    control,
    setValue,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CastVoteFormValues>({
    resolver: zodResolver(castVoteFormSchema),
    mode: 'onSubmit',
    defaultValues: { optionId: '' },
  });

  const selectedOptionId = useWatch({ control, name: 'optionId' });
  const results = data?.data;

  useEffect(() => {
    if (results?.hasVoted || results?.status === 'closed') {
      reset({ optionId: results.selectedOptionId ?? '' });
    }
  }, [reset, results?.hasVoted, results?.selectedOptionId, results?.status]);

  if (poll.status === 'draft') {
    return null;
  }

  if (isLoading && !results) {
    return (
      <div aria-label="Loading poll results" className="mt-4 space-y-2">
        <div className="h-10 animate-pulse rounded-control bg-canvas" />
        <div className="h-10 animate-pulse rounded-control bg-canvas" />
      </div>
    );
  }

  if (isError && !results) {
    const parsed = parseApiError(error, 'Unable to load poll options and results.');
    return (
      <div role="alert" className="mt-4 rounded-control border border-danger/30 bg-danger/10 p-3.5">
        <p className="text-xs font-medium text-danger">{parsed.message}</p>
        <div className="mt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {isFetching ? 'Retrying…' : 'Retry results'}
          </Button>
        </div>
      </div>
    );
  }

  const effectiveStatus = results?.status ?? poll.status;
  const hasVoted = results?.hasVoted ?? false;
  const canViewResults = results?.canViewResults ?? false;
  const isBusy = isSubmitting || isSubmittingVote;

  const handleVoteSubmit = async (values: CastVoteFormValues) => {
    if (isBusy || hasVoted || effectiveStatus !== 'active') {
      return;
    }

    try {
      await castVoteMutation({
        roomId,
        pollId: poll.id,
        optionId: values.optionId,
      }).unwrap();

      notifySuccess('Your vote has been recorded.', { id: TOAST_IDS.POLL_ACTION });
    } catch (err) {
      const parsed = parseApiError(err, 'Unable to submit vote. Please try again.');
      if (parsed.code === 'VOTE_ALREADY_CAST') {
        notifyInfo('You have already voted on this poll.', { id: TOAST_IDS.POLL_ACTION });
        void refetch();
        return;
      }
      if (parsed.code === 'POLL_CLOSED') {
        notifyError('This poll has closed and no longer accepts votes.', {
          id: TOAST_IDS.POLL_ERROR,
        });
        void refetch();
        return;
      }
      notifyError(parsed.message, { id: TOAST_IDS.POLL_ERROR });
    }
  };

  if (effectiveStatus === 'closed') {
    return (
      <div className="mt-4 space-y-3">
        {results ? (
          <PollResults results={results} isOwner={isOwner} />
        ) : (
          <p className="text-xs text-ink-muted">This poll is closed.</p>
        )}
        <p className="text-xs text-ink-muted">
          {hasVoted
            ? 'Voting has closed. Your selected vote is highlighted above.'
            : 'Voting has closed. Final results are shown above.'}
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {!hasVoted ? (
        <form
          noValidate
          onSubmit={(event) => void handleSubmit(handleVoteSubmit)(event)}
          className="space-y-3"
        >
          <PollOptionSelector
            pollId={poll.id}
            options={poll.options}
            selectedOptionId={selectedOptionId ?? ''}
            disabled={isBusy}
            error={errors.optionId?.message}
            onSelect={(optionId) =>
              setValue('optionId', optionId, { shouldValidate: true, shouldDirty: true })
            }
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {!canViewResults ? (
              <p className="text-xs text-ink-muted">
                Live results become visible after you submit your vote or the poll closes.
              </p>
            ) : (
              <span />
            )}
            <Button type="submit" variant="primary" size="sm" disabled={isBusy}>
              {isBusy ? 'Submitting…' : 'Submit vote'}
            </Button>
          </div>
        </form>
      ) : (
        <p
          role="status"
          className="rounded-control border border-success/30 bg-success/10 px-3 py-2 text-xs font-medium text-success"
        >
          Your vote has been recorded.
        </p>
      )}

      {canViewResults && results ? <PollResults results={results} isOwner={isOwner} /> : null}
    </div>
  );
}
