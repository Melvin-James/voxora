import { zodResolver } from '@hookform/resolvers/zod';
import type { KeyboardEvent } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Button } from '@/components/atoms/Button';
import {
  CHAT_VALIDATION_RULES,
  chatMessageFormSchema,
  type ChatMessageFormValues,
} from '@/features/chat/validation/chatSchemas';

export interface ChatMessageComposerProps {
  disabled?: boolean;
  onSend: (content: string) => Promise<boolean> | boolean;
  onTypingActivity: (hasContent: boolean) => void;
  onBlurStopTyping: () => void;
}

export function ChatMessageComposer({
  disabled,
  onSend,
  onTypingActivity,
  onBlurStopTyping,
}: ChatMessageComposerProps) {
  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ChatMessageFormValues>({
    resolver: zodResolver(chatMessageFormSchema),
    mode: 'onSubmit',
    defaultValues: { content: '' },
  });

  const watchedContent = useWatch({ control, name: 'content' }) ?? '';
  const contentRegistration = register('content', {
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      onTypingActivity(event.target.value.trim().length > 0);
    },
    onBlur: () => {
      onBlurStopTyping();
    },
  });

  const submitForm = async (values: ChatMessageFormValues) => {
    const trimmed = values.content.trim();
    if (!trimmed) {
      return;
    }

    onBlurStopTyping();
    reset({ content: '' });
    await onSend(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleSubmit(submitForm)();
    }
  };

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(submitForm)(event)}
      className="space-y-2 border-t border-line pt-3"
    >
      <label htmlFor="chat-composer-input" className="sr-only">
        Message
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1">
          <textarea
            id="chat-composer-input"
            rows={2}
            placeholder="Write a message… (Enter to send, Shift+Enter for newline)"
            disabled={disabled}
            aria-invalid={Boolean(errors.content)}
            aria-describedby={errors.content ? 'chat-composer-error' : undefined}
            onKeyDown={handleKeyDown}
            className="w-full resize-none rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            {...contentRegistration}
          />
        </div>
        <Button type="submit" variant="primary" size="md" disabled={disabled} className="shrink-0">
          Send
        </Button>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        {errors.content?.message ? (
          <p id="chat-composer-error" role="alert" className="text-danger">
            {errors.content.message}
          </p>
        ) : (
          <span />
        )}
        {watchedContent.length >= 1700 ? (
          <span className="text-ink-muted">
            {watchedContent.length}/{CHAT_VALIDATION_RULES.CONTENT_MAX_LENGTH}
          </span>
        ) : null}
      </div>
    </form>
  );
}
