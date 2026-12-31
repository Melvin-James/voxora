import type { PollResultsData } from '@/types/api';
import { PollResultBar } from './PollResultBar';

export interface PollResultsProps {
  results: PollResultsData;
  isOwner?: boolean;
}

export function PollResults({ results, isOwner = false }: PollResultsProps) {
  if (!results.canViewResults || results.totalVotes === null) {
    return null;
  }

  const totalLabel =
    results.totalVotes === 0
      ? 'No votes cast yet'
      : results.totalVotes === 1
        ? '1 vote cast'
        : `${results.totalVotes} votes cast`;

  const headingLabel =
    results.status === 'closed'
      ? 'Final results'
      : isOwner && !results.hasVoted
        ? 'Live results (Owner view)'
        : 'Live results';

  return (
    <div className="space-y-3" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
        <span className="font-medium text-ink">{headingLabel}</span>
        <span>{totalLabel}</span>
      </div>

      <ul className="space-y-2" aria-label="Poll results">
        {results.options.map((option) => (
          <PollResultBar
            key={option.optionId}
            option={option}
            isSelectedByViewer={results.selectedOptionId === option.optionId}
          />
        ))}
      </ul>
    </div>
  );
}
