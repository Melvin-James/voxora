import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppDispatch, useAppSelector } from '@/app/store/hooks';
import { parseApiError } from '@/features/auth/utils/apiError';
import {
  markChatMessageDeletedInCache,
  markOptimisticMessageFailedInCache,
  removeOptimisticMessageFromCache,
  upsertChatMessageInCache,
  upsertOptimisticMessageInCache,
  useDeleteChatMessageMutation,
  useEditChatMessageMutation,
  useSendChatMessageMutation,
  type ChatDisplayMessage,
} from '@/features/chat/chatApi';
import { notifyError, TOAST_IDS } from '@/lib/toast';
import { getSocketClient } from '@/services/socket/socketClient';
import {
  SOCKET_CHAT_EVENTS,
  SOCKET_LIFECYCLE_EVENTS,
  type SocketChatMessageDeletedPayload,
  type SocketChatMessageNewPayload,
  type SocketChatMessageUpdatedPayload,
  type SocketChatPresenceUpdatePayload,
  type SocketChatTypingUpdatePayload,
} from '@/services/socket/socketEvents';
import type { ChatMessage, ChatPresenceUser, ChatTypingUser } from '@/types/api';

const CLIENT_TYPING_THROTTLE_MS = 1500;
const CLIENT_TYPING_IDLE_STOP_MS = 3000;
const SOCKET_ACK_TIMEOUT_MS = 8000;

export function generateClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface RoomChatPresenceState {
  onlineCount: number;
  users: ChatPresenceUser[];
}

export interface UseRoomChatSocketOptions {
  roomId: string;
  enabled: boolean;
  onOwnMessageSent?: () => void;
  onIncomingMessage?: (senderId: string) => void;
}

export function useRoomChatSocket({
  roomId,
  enabled,
  onOwnMessageSent,
  onIncomingMessage,
}: UseRoomChatSocketOptions) {
  const dispatch = useAppDispatch();
  const authStatus = useAppSelector((state) => state.auth.status);
  const accessToken = useAppSelector((state) => state.auth.accessToken);
  const currentUser = useAppSelector((state) => state.auth.user);

  const [sendChatMessageMutation] = useSendChatMessageMutation();
  const [editChatMessageMutation] = useEditChatMessageMutation();
  const [deleteChatMessageMutation] = useDeleteChatMessageMutation();

  const [presence, setPresence] = useState<RoomChatPresenceState>({ onlineCount: 0, users: [] });
  const [typingUsers, setTypingUsers] = useState<ChatTypingUser[]>([]);

  const lastTypingEmitAtRef = useRef<number>(0);
  const isTypingActiveRef = useRef<boolean>(false);
  const typingIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onOwnMessageSentRef = useRef(onOwnMessageSent);
  const onIncomingMessageRef = useRef(onIncomingMessage);

  useEffect(() => {
    onOwnMessageSentRef.current = onOwnMessageSent;
    onIncomingMessageRef.current = onIncomingMessage;
  }, [onIncomingMessage, onOwnMessageSent]);

  const stopTypingNow = useCallback(() => {
    if (typingIdleTimerRef.current) {
      clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = null;
    }

    if (!isTypingActiveRef.current) {
      return;
    }

    isTypingActiveRef.current = false;
    lastTypingEmitAtRef.current = 0;

    const socket = getSocketClient();
    if (socket.connected && roomId) {
      socket.emit(SOCKET_CHAT_EVENTS.TYPING_STOP, { roomId });
    }
  }, [roomId]);

  const notifyTypingActivity = useCallback(
    (hasContent: boolean) => {
      if (!enabled || !roomId || authStatus !== 'authenticated') {
        return;
      }

      if (!hasContent) {
        stopTypingNow();
        return;
      }

      const socket = getSocketClient();
      if (!socket.connected) {
        return;
      }

      if (typingIdleTimerRef.current) {
        clearTimeout(typingIdleTimerRef.current);
      }
      typingIdleTimerRef.current = setTimeout(() => {
        stopTypingNow();
      }, CLIENT_TYPING_IDLE_STOP_MS);

      const now = Date.now();
      if (
        !isTypingActiveRef.current ||
        now - lastTypingEmitAtRef.current >= CLIENT_TYPING_THROTTLE_MS
      ) {
        isTypingActiveRef.current = true;
        lastTypingEmitAtRef.current = now;
        socket.emit(SOCKET_CHAT_EVENTS.TYPING_START, { roomId });
      }
    },
    [authStatus, enabled, roomId, stopTypingNow],
  );

  useEffect(() => {
    if (!enabled || !roomId || authStatus !== 'authenticated' || !accessToken) {
      return;
    }

    const socket = getSocketClient();

    const handleMessageNew = (payload: SocketChatMessageNewPayload) => {
      if (payload.message.roomId !== roomId) {
        return;
      }
      upsertChatMessageInCache(dispatch, roomId, payload.message);
      setTypingUsers((prev) => prev.filter((u) => u.userId !== payload.message.sender.id));
      onIncomingMessageRef.current?.(payload.message.sender.id);
    };

    const handleMessageUpdated = (payload: SocketChatMessageUpdatedPayload) => {
      if (payload.message.roomId !== roomId) {
        return;
      }
      upsertChatMessageInCache(dispatch, roomId, payload.message);
    };

    const handleMessageDeleted = (payload: SocketChatMessageDeletedPayload) => {
      if (payload.roomId !== roomId) {
        return;
      }
      markChatMessageDeletedInCache(dispatch, roomId, {
        messageId: payload.messageId,
        deletedAt: payload.deletedAt,
      });
    };

    const handleTypingUpdate = (payload: SocketChatTypingUpdatePayload) => {
      if (payload.roomId !== roomId) {
        return;
      }
      const myUserId = currentUser?.id;
      setTypingUsers(
        myUserId ? payload.typingUsers.filter((u) => u.userId !== myUserId) : payload.typingUsers,
      );
    };

    const handlePresenceUpdate = (payload: SocketChatPresenceUpdatePayload) => {
      if (payload.roomId !== roomId) {
        return;
      }
      setPresence({ onlineCount: payload.onlineCount, users: payload.users });
    };

    const handleDisconnect = () => {
      setTypingUsers([]);
      isTypingActiveRef.current = false;
      if (typingIdleTimerRef.current) {
        clearTimeout(typingIdleTimerRef.current);
        typingIdleTimerRef.current = null;
      }
    };

    socket.on(SOCKET_CHAT_EVENTS.MESSAGE_NEW, handleMessageNew);
    socket.on(SOCKET_CHAT_EVENTS.MESSAGE_UPDATED, handleMessageUpdated);
    socket.on(SOCKET_CHAT_EVENTS.MESSAGE_DELETED, handleMessageDeleted);
    socket.on(SOCKET_CHAT_EVENTS.TYPING_UPDATE, handleTypingUpdate);
    socket.on(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, handlePresenceUpdate);
    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);

    return () => {
      stopTypingNow();
      setPresence({ onlineCount: 0, users: [] });
      setTypingUsers([]);
      socket.off(SOCKET_CHAT_EVENTS.MESSAGE_NEW, handleMessageNew);
      socket.off(SOCKET_CHAT_EVENTS.MESSAGE_UPDATED, handleMessageUpdated);
      socket.off(SOCKET_CHAT_EVENTS.MESSAGE_DELETED, handleMessageDeleted);
      socket.off(SOCKET_CHAT_EVENTS.TYPING_UPDATE, handleTypingUpdate);
      socket.off(SOCKET_CHAT_EVENTS.PRESENCE_UPDATE, handlePresenceUpdate);
      socket.off(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);
    };
  }, [accessToken, authStatus, currentUser?.id, dispatch, enabled, roomId, stopTypingNow]);

  const dispatchMessageAttempt = useCallback(
    async (content: string, clientMessageId: string): Promise<boolean> => {
      const nowIso = new Date().toISOString();
      const optimistic: ChatDisplayMessage = {
        id: `optimistic:${clientMessageId}`,
        roomId,
        sender: {
          id: currentUser?.id ?? 'me',
          displayName: currentUser?.displayName ?? 'You',
        },
        content,
        clientMessageId,
        deleted: false,
        editedAt: null,
        deletedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deliveryStatus: 'sending',
      };

      upsertOptimisticMessageInCache(dispatch, roomId, optimistic);
      onOwnMessageSentRef.current?.();
      stopTypingNow();

      const socket = getSocketClient();

      if (socket.connected) {
        return new Promise<boolean>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              const timeoutMsg = 'Message send timed out. Please retry.';
              markOptimisticMessageFailedInCache(dispatch, roomId, clientMessageId, timeoutMsg);
              notifyError(timeoutMsg, { id: TOAST_IDS.CHAT_ERROR });
              resolve(false);
            }
          }, SOCKET_ACK_TIMEOUT_MS);

          socket.emit(
            SOCKET_CHAT_EVENTS.MESSAGE_SEND,
            { roomId, content, clientMessageId },
            (ack) => {
              if (settled) {
                return;
              }
              settled = true;
              clearTimeout(timer);

              if (ack.ok) {
                upsertChatMessageInCache(dispatch, roomId, ack.data);
                resolve(true);
                return;
              }

              const errMsg = ack.error.message || 'Unable to send message. Please retry.';
              markOptimisticMessageFailedInCache(dispatch, roomId, clientMessageId, errMsg);
              notifyError(errMsg, { id: TOAST_IDS.CHAT_ERROR });
              resolve(false);
            },
          );
        });
      }

      try {
        await sendChatMessageMutation({ roomId, content, clientMessageId }).unwrap();
        return true;
      } catch (err) {
        const parsed = parseApiError(err, 'Unable to send message. Please retry.');
        markOptimisticMessageFailedInCache(dispatch, roomId, clientMessageId, parsed.message);
        notifyError(parsed.message, { id: TOAST_IDS.CHAT_ERROR });
        return false;
      }
    },
    [
      currentUser?.displayName,
      currentUser?.id,
      dispatch,
      roomId,
      sendChatMessageMutation,
      stopTypingNow,
    ],
  );

  const sendMessage = useCallback(
    async (content: string): Promise<boolean> => {
      return dispatchMessageAttempt(content, generateClientMessageId());
    },
    [dispatchMessageAttempt],
  );

  const retryFailedMessage = useCallback(
    async (message: ChatDisplayMessage): Promise<boolean> => {
      if (!message.content) {
        return false;
      }
      return dispatchMessageAttempt(message.content, message.clientMessageId);
    },
    [dispatchMessageAttempt],
  );

  const dismissFailedMessage = useCallback(
    (clientMessageId: string) => {
      removeOptimisticMessageFromCache(dispatch, roomId, clientMessageId);
    },
    [dispatch, roomId],
  );

  const editMessage = useCallback(
    async (messageId: string, content: string): Promise<ChatMessage | null> => {
      const socket = getSocketClient();

      if (socket.connected) {
        return new Promise<ChatMessage | null>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              const timeoutMsg = 'Message edit timed out. Please try again.';
              notifyError(timeoutMsg, { id: TOAST_IDS.CHAT_ERROR });
              resolve(null);
            }
          }, SOCKET_ACK_TIMEOUT_MS);

          socket.emit(SOCKET_CHAT_EVENTS.MESSAGE_EDIT, { roomId, messageId, content }, (ack) => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (ack.ok) {
              upsertChatMessageInCache(dispatch, roomId, ack.data);
              resolve(ack.data);
              return;
            }
            notifyError(ack.error.message || 'Unable to edit message.', {
              id: TOAST_IDS.CHAT_ERROR,
            });
            resolve(null);
          });
        });
      }

      try {
        const res = await editChatMessageMutation({ roomId, messageId, content }).unwrap();
        return res.data;
      } catch (err) {
        const parsed = parseApiError(err, 'Unable to edit message. Please try again.');
        notifyError(parsed.message, { id: TOAST_IDS.CHAT_ERROR });
        return null;
      }
    },
    [dispatch, editChatMessageMutation, roomId],
  );

  const deleteMessage = useCallback(
    async (messageId: string): Promise<boolean> => {
      const socket = getSocketClient();

      if (socket.connected) {
        return new Promise<boolean>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              notifyError('Message deletion timed out. Please try again.', {
                id: TOAST_IDS.CHAT_ERROR,
              });
              resolve(false);
            }
          }, SOCKET_ACK_TIMEOUT_MS);

          socket.emit(SOCKET_CHAT_EVENTS.MESSAGE_DELETE, { roomId, messageId }, (ack) => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            if (ack.ok) {
              markChatMessageDeletedInCache(dispatch, roomId, {
                messageId: ack.data.id,
                deletedAt: ack.data.deletedAt ?? new Date().toISOString(),
              });
              resolve(true);
              return;
            }
            notifyError(ack.error.message || 'Unable to delete message.', {
              id: TOAST_IDS.CHAT_ERROR,
            });
            resolve(false);
          });
        });
      }

      try {
        await deleteChatMessageMutation({ roomId, messageId }).unwrap();
        return true;
      } catch (err) {
        const parsed = parseApiError(err, 'Unable to delete message. Please try again.');
        notifyError(parsed.message, { id: TOAST_IDS.CHAT_ERROR });
        return false;
      }
    },
    [deleteChatMessageMutation, dispatch, roomId],
  );

  return {
    presence,
    typingUsers,
    sendMessage,
    retryFailedMessage,
    dismissFailedMessage,
    editMessage,
    deleteMessage,
    notifyTypingActivity,
    stopTypingNow,
  };
}
