import { useCallback, useRef, useState } from 'react';
import { useAppSelector } from '@/app/store/hooks';
import { Button } from '@/components/atoms/Button';
import { ConfirmDialog } from '@/components/molecules/ConfirmDialog';
import { parseApiError } from '@/features/auth/utils/apiError';
import { useGetRoomMessagesQuery, type ChatDisplayMessage } from '@/features/chat/chatApi';
import { useRoomChatSocket } from '@/features/chat/useRoomChatSocket';
import { ChatLoadingState } from './ChatLoadingState';
import { ChatMessageComposer } from './ChatMessageComposer';
import { ChatMessageList } from './ChatMessageList';
import { ChatPresenceIndicator } from './ChatPresenceIndicator';
import { ChatTypingIndicator } from './ChatTypingIndicator';

export interface ChatPanelProps {
  roomId: string;
}

export function ChatPanel({ roomId }: ChatPanelProps) {
  const currentUser = useAppSelector((state) => state.auth.user);
  const currentUserId = currentUser?.id;
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [deletingTarget, setDeletingTarget] = useState<ChatDisplayMessage | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);

  const queryArg = cursor ? { roomId, limit: 30, cursor } : { roomId, limit: 30 };
  const { data, isLoading, isFetching, isError, error, refetch } = useGetRoomMessagesQuery(
    queryArg,
    { skip: !roomId },
  );

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = listContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
      isNearBottomRef.current = true;
      setUnreadCount(0);
    });
  }, []);

  const handleScrollPositionChange = useCallback((nearBottom: boolean) => {
    isNearBottomRef.current = nearBottom;
    if (nearBottom) {
      setUnreadCount(0);
    }
  }, []);

  const handleIncomingMessage = useCallback(
    (senderId: string) => {
      const isOwn = Boolean(currentUserId && senderId === currentUserId);
      if (isOwn || isNearBottomRef.current) {
        scrollToBottom();
      } else {
        setUnreadCount((prev) => prev + 1);
      }
    },
    [currentUserId, scrollToBottom],
  );

  const {
    presence,
    typingUsers,
    sendMessage,
    retryFailedMessage,
    dismissFailedMessage,
    editMessage,
    deleteMessage,
    notifyTypingActivity,
    stopTypingNow,
  } = useRoomChatSocket({
    roomId,
    enabled: Boolean(roomId),
    onOwnMessageSent: scrollToBottom,
    onIncomingMessage: handleIncomingMessage,
  });

  const messages = data?.data.messages ?? [];
  const pagination = data?.data.pagination;

  const handleLoadOlder = () => {
    if (pagination?.hasMore && pagination.nextCursor && !isFetching) {
      setCursor(pagination.nextCursor);
    }
  };

  const handleSaveEdit = async (messageId: string, content: string): Promise<boolean> => {
    const updated = await editMessage(messageId, content);
    return Boolean(updated);
  };

  const handleConfirmDelete = async () => {
    if (!deletingTarget) {
      return;
    }
    setIsDeleting(true);
    try {
      const ok = await deleteMessage(deletingTarget.id);
      if (ok) {
        setDeletingTarget(null);
      }
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <section
      aria-labelledby="room-chat-heading"
      className="flex flex-col rounded-card border border-line bg-surface p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
        <div>
          <h2 id="room-chat-heading" className="text-lg font-semibold text-ink">
            Room Chat
          </h2>
          <p className="text-xs text-ink-muted">Live discussion with room members.</p>
        </div>

        <ChatPresenceIndicator onlineCount={presence.onlineCount} users={presence.users} />
      </div>

      <div className="mt-4 space-y-3">
        {isLoading ? (
          <ChatLoadingState />
        ) : isError ? (
          <div
            role="alert"
            className="rounded-control border border-danger/30 bg-danger/10 p-5 text-center"
          >
            <p className="text-sm font-medium text-danger">Unable to load room chat</p>
            <p className="mt-1 text-xs text-ink-muted">
              {parseApiError(error, 'An error occurred while loading messages.').message}
            </p>
            <div className="mt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={() => void refetch()}
              >
                {isFetching ? 'Retrying…' : 'Try again'}
              </Button>
            </div>
          </div>
        ) : (
          <ChatMessageList
            messages={messages}
            currentUserId={currentUser?.id}
            hasMore={Boolean(pagination?.hasMore)}
            isFetchingOlder={isFetching}
            unreadCount={unreadCount}
            containerRef={listContainerRef}
            onScrollPositionChange={handleScrollPositionChange}
            onJumpToLatest={scrollToBottom}
            onLoadOlder={handleLoadOlder}
            onSaveEdit={handleSaveEdit}
            onRequestDelete={(message) => setDeletingTarget(message)}
            onRetrySend={retryFailedMessage}
            onDismissFailed={dismissFailedMessage}
          />
        )}

        <ChatTypingIndicator typingUsers={typingUsers} />

        <ChatMessageComposer
          disabled={isLoading || isError}
          onSend={sendMessage}
          onTypingActivity={notifyTypingActivity}
          onBlurStopTyping={stopTypingNow}
        />
      </div>

      <ConfirmDialog
        open={Boolean(deletingTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isDeleting) {
            setDeletingTarget(null);
          }
        }}
        title="Delete this message?"
        description="This message will be permanently replaced with a deleted placeholder for everyone in the room."
        confirmLabel="Delete message"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
      />
    </section>
  );
}
