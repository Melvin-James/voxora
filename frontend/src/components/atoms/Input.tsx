import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/utils/cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { hasError = false, className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      aria-invalid={hasError || props['aria-invalid'] ? true : undefined}
      className={cn(
        'w-full rounded-control border bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 disabled:cursor-not-allowed disabled:bg-canvas disabled:opacity-60',
        hasError
          ? 'border-danger focus-visible:outline-danger'
          : 'border-line hover:border-ink-muted/50 focus-visible:border-brand focus-visible:outline-brand',
        className,
      )}
      {...props}
    />
  );
});
