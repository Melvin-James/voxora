import { useEffect, useRef } from 'react';
import { useAppDispatch, useAppSelector } from '@/app/store/hooks';
import { chatApi } from '@/features/chat/chatApi';
import { pollsApi } from '@/features/polls/pollsApi';
import { roomsApi } from '@/features/rooms/roomsApi';
import { getSocketClient } from '@/services/socket/socketClient';
import {
  SOCKET_LIFECYCLE_EVENTS,
  SOCKET_ROOM_EVENTS,
  type SocketRoomErrorPayload,
} from '@/services/socket/socketEvents';

export interface UseRoomSocketSubscriptionOptions {
  roomId: string | undefined;
  enabled: boolean;
  onAccessDenied?: () => void;
}

/**
 * Coordinates the single room:join / room:leave subscription and reconnect catch-up
 * for both polls and chat inside a room detail session.
 */
export function useRoomSocketSubscription({
  roomId,
  enabled,
  onAccessDenied,
}: UseRoomSocketSubscriptionOptions): void {
  const dispatch = useAppDispatch();
  const authStatus = useAppSelector((state) => state.auth.status);
  const accessToken = useAppSelector((state) => state.auth.accessToken);
  const hasDisconnectedRef = useRef(false);
  const onAccessDeniedRef = useRef(onAccessDenied);

  useEffect(() => {
    onAccessDeniedRef.current = onAccessDenied;
  }, [onAccessDenied]);

  useEffect(() => {
    if (!enabled || !roomId || authStatus !== 'authenticated' || !accessToken) {
      return;
    }

    const socket = getSocketClient();

    const joinRoomChannel = (isReconnect: boolean) => {
      socket.emit(SOCKET_ROOM_EVENTS.JOIN, { roomId }, (ack) => {
        if (ack?.ok && isReconnect) {
          dispatch(
            pollsApi.util.invalidateTags([
              { type: 'Polls', id: `RESULTS-ROOM-${roomId}` },
              { type: 'Polls', id: `LIST-${roomId}-all` },
            ]),
          );
          dispatch(chatApi.util.invalidateTags([{ type: 'ChatMessages', id: `LIST-${roomId}` }]));
        }
      });
    };

    const handleConnect = () => {
      const isReconnect = hasDisconnectedRef.current;
      hasDisconnectedRef.current = false;
      joinRoomChannel(isReconnect);
    };

    const handleDisconnect = () => {
      hasDisconnectedRef.current = true;
    };

    const handleRoomError = (payload: SocketRoomErrorPayload) => {
      if (payload.roomId === roomId && payload.code === 'ROOM_ACCESS_DENIED') {
        dispatch(roomsApi.util.invalidateTags([{ type: 'Rooms', id: roomId }]));
        onAccessDeniedRef.current?.();
      }
    };

    socket.on(SOCKET_LIFECYCLE_EVENTS.CONNECT, handleConnect);
    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);
    socket.on(SOCKET_ROOM_EVENTS.ERROR, handleRoomError);

    if (socket.connected) {
      joinRoomChannel(false);
    }

    return () => {
      socket.off(SOCKET_LIFECYCLE_EVENTS.CONNECT, handleConnect);
      socket.off(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);
      socket.off(SOCKET_ROOM_EVENTS.ERROR, handleRoomError);
      if (socket.connected) {
        socket.emit(SOCKET_ROOM_EVENTS.LEAVE, { roomId });
      }
    };
  }, [accessToken, authStatus, dispatch, enabled, roomId]);
}
