import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import type { ChatDisplayMessage } from '@/features/chat/chatApi';
import {
  chatMessageFormSchema,
  type ChatMessageFormValues,
} from '@/features/chat/validation/chatSchemas';
import { ChatMessageActions } from './ChatMessageActions';

export interface ChatMessageItemProps {
  message: ChatDisplayMessage;
  isOwnMessage: boolean;
  onSaveEdit: (messageId: string, content: string) => Promise<boolean>;
  onRequestDelete: (message: ChatDisplayMessage) => void;
  onRetrySend: (message: ChatDisplayMessage) => Promise<boolean>;
  onDismissFailed: (clientMessageId: string) => void;
}

function formatMessageTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatMessageItem({
  message,
  isOwnMessage,
  onSaveEdit,
  onRequestDelete,
  onRetrySend,
  onDismissFailed,
}: ChatMessageItemProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ChatMessageFormValues>({
    resolver: zodResolver(chatMessageFormSchema),
    mode: 'onSubmit',
    defaultValues: { content: message.content ?? '' },
  });

  const handleEnterEdit = () => {
    reset({ content: message.content ?? '' });
    setIsEditing(true);
  };

  const handleEditSubmit = async (values: ChatMessageFormValues) => {
    if (values.content === (message.content ?? '').trim()) {
      setIsEditing(false);
      return;
    }

    setIsSavingEdit(true);
    try {
      const ok = await onSaveEdit(message.id, values.content);
      if (ok) {
        setIsEditing(false);
      }
    } finally {
      setIsSavingEdit(false);
    }
  };

  const effectiveEditing = isEditing && !message.deleted;
  const canManage = isOwnMessage && !message.deleted && !message.deliveryStatus;

  return (
    <li
      data-testid={`chat-message-${message.id}`}
      className="rounded-control border border-line bg-canvas/60 px-3.5 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-ink">{message.sender.displayName}</span>
          {isOwnMessage ? <Badge tone="brand">You</Badge> : null}
          <time dateTime={message.createdAt} className="text-[11px] text-ink-muted">
            {formatMessageTime(message.createdAt)}
          </time>
          {message.editedAt && !message.deleted ? (
            <span className="text-[11px] text-ink-muted">(edited)</span>
          ) : null}
        </div>

        {canManage && !effectiveEditing ? (
          <ChatMessageActions onEdit={handleEnterEdit} onDelete={() => onRequestDelete(message)} />
        ) : null}
      </div>

      {effectiveEditing ? (
        <form
          noValidate
          onSubmit={(event) => void handleSubmit(handleEditSubmit)(event)}
          className="mt-2 space-y-2"
        >
          <label htmlFor={`edit-msg-${message.id}`} className="sr-only">
            Edit message content
          </label>
          <textarea
            id={`edit-msg-${message.id}`}
            rows={2}
            aria-invalid={Boolean(errors.content)}
            className="w-full resize-none rounded-control border border-line bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-brand focus:outline-none"
            disabled={isSavingEdit}
            {...register('content')}
          />
          {errors.content?.message ? (
            <p role="alert" className="text-xs text-danger">
              {errors.content.message}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSavingEdit}
              onClick={() => {
                setIsEditing(false);
                reset({ content: message.content ?? '' });
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={isSavingEdit}>
              {isSavingEdit ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </form>
      ) : message.deleted ? (
        <p className="mt-1.5 text-sm italic text-ink-muted">This message was deleted</p>
      ) : (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
          {message.content}
        </p>
      )}

      {message.deliveryStatus === 'sending' ? (
        <p className="mt-1 text-[11px] text-ink-muted">Sending…</p>
      ) : null}

      {message.deliveryStatus === 'failed' ? (
        <div
          role="alert"
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-control border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-xs text-danger"
        >
          <span>{message.deliveryError || 'Message failed to send.'}</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void onRetrySend(message)}
            >
              Retry
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onDismissFailed(message.clientMessageId)}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
