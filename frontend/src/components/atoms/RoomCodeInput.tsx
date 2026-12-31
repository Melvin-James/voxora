import { forwardRef, type ClipboardEvent } from 'react';
import { cn } from '@/utils/cn';
import { Input, type InputProps } from './Input';

export interface RoomCodeInputProps extends Omit<InputProps, 'type' | 'maxLength'> {
  onNormalizedChange?: (value: string) => void;
}

export const RoomCodeInput = forwardRef<HTMLInputElement, RoomCodeInputProps>(
  function RoomCodeInput({ className, onChange, onPaste, onNormalizedChange, ...props }, ref) {
    const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
      const pasted = event.clipboardData.getData('text');
      const upper = pasted.trim().toUpperCase();
      if (upper && onNormalizedChange) {
        event.preventDefault();
        onNormalizedChange(upper);
      }
      onPaste?.(event);
    };

    return (
      <Input
        ref={ref}
        type="text"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        maxLength={16}
        placeholder="VX-7K9P2M"
        className={cn('font-mono text-base uppercase tracking-wider', className)}
        onChange={(event) => {
          event.target.value = event.target.value.toUpperCase();
          onChange?.(event);
        }}
        onPaste={handlePaste}
        {...props}
      />
    );
  },
);
