import type { PollOption } from '@/types/api';
import { cn } from '@/utils/cn';

export interface PollOptionSelectorProps {
  pollId: string;
  options: ReadonlyArray<PollOption>;
  selectedOptionId: string;
  disabled?: boolean;
  error?: string;
  onSelect: (optionId: string) => void;
}

export function PollOptionSelector({
  pollId,
  options,
  selectedOptionId,
  disabled = false,
  error,
  onSelect,
}: PollOptionSelectorProps) {
  const errorId = `poll-vote-error-${pollId}`;

  return (
    <fieldset
      className="space-y-2"
      aria-describedby={error ? errorId : undefined}
      disabled={disabled}
    >
      <legend className="sr-only">Choose one option</legend>
      <div role="radiogroup" aria-label="Poll choices" className="space-y-2">
        {options.map((option) => {
          const inputId = `poll-${pollId}-opt-${option.id}`;
          const isChecked = selectedOptionId === option.id;

          return (
            <label
              key={option.id}
              htmlFor={inputId}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-control border px-3.5 py-2.5 text-sm transition-colors',
                'focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-brand',
                disabled && 'cursor-not-allowed opacity-70',
                isChecked
                  ? 'border-brand bg-brand/8 font-medium text-ink'
                  : 'border-line bg-canvas text-ink hover:border-brand/40',
              )}
            >
              <input
                id={inputId}
                type="radio"
                name={`poll-vote-${pollId}`}
                value={option.id}
                checked={isChecked}
                disabled={disabled}
                onChange={() => onSelect(option.id)}
                className="h-4 w-4 accent-brand focus:outline-none"
              />
              <span>{option.text}</span>
            </label>
          );
        })}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
