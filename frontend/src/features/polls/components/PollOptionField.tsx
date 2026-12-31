import type { InputHTMLAttributes } from 'react';
import { Button } from '@/components/atoms/Button';
import { Input } from '@/components/atoms/Input';
import { FormField } from '@/components/molecules/FormField';

export interface PollOptionFieldProps {
  id: string;
  index: number;
  error?: string;
  canRemove: boolean;
  disabled?: boolean;
  onRemove: () => void;
  inputProps: InputHTMLAttributes<HTMLInputElement>;
}

export function PollOptionField({
  id,
  index,
  error,
  canRemove,
  disabled = false,
  onRemove,
  inputProps,
}: PollOptionFieldProps) {
  return (
    <FormField id={id} label={`Option ${index + 1}`} required error={error}>
      <div className="flex items-start gap-2">
        <Input
          id={id}
          type="text"
          placeholder={`Choice ${index + 1}`}
          hasError={Boolean(error)}
          disabled={disabled}
          aria-describedby={error ? `${id}-error` : undefined}
          {...inputProps}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || !canRemove}
          aria-label={`Remove option ${index + 1}`}
          onClick={onRemove}
          className="shrink-0"
        >
          Remove
        </Button>
      </div>
    </FormField>
  );
}
