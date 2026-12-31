import { forwardRef, type ClipboardEvent } from 'react';
import { cn } from '@/utils/cn';
import { Input, type InputProps } from './Input';

function sanitizeOtpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export interface OtpCodeInputProps extends Omit<
  InputProps,
  'type' | 'inputMode' | 'maxLength' | 'onChange' | 'value'
> {
  value: string;
  onValueChange: (digits: string) => void;
}

export const OtpCodeInput = forwardRef<HTMLInputElement, OtpCodeInputProps>(function OtpCodeInput(
  { value, onValueChange, className, onPaste, ...props },
  ref,
) {
  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text');
    onValueChange(sanitizeOtpInput(pasted));
    onPaste?.(event);
  };

  return (
    <Input
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="000000"
      className={cn('text-center font-mono text-xl tracking-[0.4em]', className)}
      value={value}
      onChange={(event) => onValueChange(sanitizeOtpInput(event.target.value))}
      onPaste={handlePaste}
      {...props}
    />
  );
});
