import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { Button } from '@/components/atoms/Button';
import type { ChatDisplayMessage } from '@/features/chat/chatApi';
import { ChatEmptyState } from './ChatEmptyState';
import { ChatMessageItem } from './ChatMessageItem';

export interface ChatMessageListProps {
  messages: ChatDisplayMessage[];
  currentUserId: string | undefined;
  hasMore: boolean;
  isFetchingOlder: boolean;
  unreadCount: number;
  containerRef: RefObject<HTMLDivElement | null>;
  onScrollPositionChange: (isNearBottom: boolean) => void;
  onJumpToLatest: () => void;
  onLoadOlder: () => void;
  onSaveEdit: (messageId: string, content: string) => Promise<boolean>;
  onRequestDelete: (message: ChatDisplayMessage) => void;
  onRetrySend: (message: ChatDisplayMessage) => Promise<boolean>;
  onDismissFailed: (clientMessageId: string) => void;
}

export const NEAR_BOTTOM_THRESHOLD_PX = 80;

export function ChatMessageList({
  messages,
  currentUserId,
  hasMore,
  isFetchingOlder,
  unreadCount,
  containerRef,
  onScrollPositionChange,
  onJumpToLatest,
  onLoadOlder,
  onSaveEdit,
  onRequestDelete,
  onRetrySend,
  onDismissFailed,
}: ChatMessageListProps) {
  const hasInitialScrolledRef = useRef(false);
  const pendingPrependHeightRef = useRef<number | null>(null);

  const chronologicalMessages = useMemo(() => [...messages].reverse(), [messages]);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    onScrollPositionChange(distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX);
  };

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    if (pendingPrependHeightRef.current !== null) {
      const delta = el.scrollHeight - pendingPrependHeightRef.current;
      el.scrollTop += Math.max(0, delta);
      pendingPrependHeightRef.current = null;
      return;
    }

    if (!hasInitialScrolledRef.current && chronologicalMessages.length > 0) {
      hasInitialScrolledRef.current = true;
      el.scrollTop = el.scrollHeight;
      onScrollPositionChange(true);
    }
  }, [chronologicalMessages, containerRef, onScrollPositionChange]);

  const handleClickLoadOlder = () => {
    const el = containerRef.current;
    if (el) {
      pendingPrependHeightRef.current = el.scrollHeight;
    }
    onLoadOlder();
  };

  if (chronologicalMessages.length === 0) {
    return <ChatEmptyState />;
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        aria-label="Room chat messages"
        className="max-h-[26rem] space-y-3 overflow-y-auto pr-1 sm:max-h-[30rem]"
      >
        {hasMore ? (
          <div className="flex justify-center pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isFetchingOlder}
              onClick={handleClickLoadOlder}
            >
              {isFetchingOlder ? 'Loading older…' : 'Load older messages'}
            </Button>
          </div>
        ) : null}

        <ol className="space-y-2.5">
          {chronologicalMessages.map((msg) => (
            <ChatMessageItem
              key={msg.clientMessageId || msg.id}
              message={msg}
              isOwnMessage={Boolean(currentUserId && msg.sender.id === currentUserId)}
              onSaveEdit={onSaveEdit}
              onRequestDelete={onRequestDelete}
              onRetrySend={onRetrySend}
              onDismissFailed={onDismissFailed}
            />
          ))}
        </ol>
      </div>

      {unreadCount > 0 ? (
        <div className="mt-2 flex justify-center">
          <Button type="button" variant="outline" size="sm" onClick={onJumpToLatest}>
            Jump to latest ({unreadCount} new)
          </Button>
        </div>
      ) : null}
    </div>
  );
}
