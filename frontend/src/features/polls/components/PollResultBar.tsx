import { Badge } from '@/components/atoms/Badge';
import type { PollOptionResult } from '@/types/api';
import { cn } from '@/utils/cn';

export interface PollResultBarProps {
  option: PollOptionResult;
  isSelectedByViewer: boolean;
}

export function PollResultBar({ option, isSelectedByViewer }: PollResultBarProps) {
  const votes = option.votes ?? 0;
  const percentage = option.percentage ?? 0;
  const voteLabel = votes === 1 ? '1 vote' : `${votes} votes`;

  return (
    <li
      className={cn(
        'rounded-control border px-3.5 py-2.5 transition-colors',
        isSelectedByViewer ? 'border-brand/50 bg-brand/5' : 'border-line bg-canvas',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('text-ink', isSelectedByViewer && 'font-semibold')}>
            {option.text}
          </span>
          {isSelectedByViewer ? <Badge tone="brand">Your vote</Badge> : null}
        </div>
        <span className="font-mono text-xs font-medium text-ink-muted">
          {voteLabel} ({percentage}%)
        </span>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-line/70">
        <div
          role="progressbar"
          aria-label={`${option.text} vote share`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percentage}
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            isSelectedByViewer ? 'bg-brand' : 'bg-accent',
          )}
          style={{ width: `${Math.min(100, Math.max(0, percentage))}%` }}
        />
      </div>
    </li>
  );
}
