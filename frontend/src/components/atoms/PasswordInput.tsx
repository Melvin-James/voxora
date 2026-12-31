import { forwardRef, useState, type InputHTMLAttributes } from 'react';
import { cn } from '@/utils/cn';
import { Input } from './Input';

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  hasError?: boolean;
}

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ hasError = false, className, ...props }, ref) {
    const [visible, setVisible] = useState(false);

    return (
      <div className="relative">
        <Input
          ref={ref}
          type={visible ? 'text' : 'password'}
          hasError={hasError}
          className={cn('pr-11', className)}
          {...props}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex items-center px-3 text-ink-muted transition-colors hover:text-ink cursor-pointer"
        >
          {visible ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              className="h-4 w-4"
            >
              <path d="M3 3l18 18" strokeLinecap="round" strokeLinejoin="round" />
              <path
                d="M10.58 10.58A2 2 0 0 0 13.42 13.42"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M9.88 5.09A10.94 10.94 0 0 1 12 4.9c5.05 0 9.27 3.11 10.5 7.1a10.67 10.67 0 0 1-3.11 4.65M6.61 6.61A10.66 10.66 0 0 0 1.5 12c1.23 3.99 5.45 7.1 10.5 7.1a10.9 10.9 0 0 0 5.39-1.41"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              className="h-4 w-4"
            >
              <path
                d="M1.5 12C2.73 8.01 6.95 4.9 12 4.9s9.27 3.11 10.5 7.1c-1.23 3.99-5.45 7.1-10.5 7.1S2.73 15.99 1.5 12Z"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="12" r="2.75" />
            </svg>
          )}
        </button>
      </div>
    );
  },
);
