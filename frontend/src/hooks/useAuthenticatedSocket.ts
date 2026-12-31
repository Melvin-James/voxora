import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '@/app/store/hooks';
import { setSocketStatus } from '@/app/store/uiSlice';
import { disconnectSocketClient, getSocketClient } from '@/services/socket/socketClient';
import { SOCKET_LIFECYCLE_EVENTS } from '@/services/socket/socketEvents';

export function useAuthenticatedSocket(enabled = true): void {
  const dispatch = useAppDispatch();
  const authStatus = useAppSelector((state) => state.auth.status);
  const accessToken = useAppSelector((state) => state.auth.accessToken);

  useEffect(() => {
    if (
      !enabled ||
      authStatus === 'unauthenticated' ||
      authStatus === 'initializing' ||
      !accessToken
    ) {
      disconnectSocketClient();
      dispatch(setSocketStatus('disconnected'));
      return;
    }

    const socket = getSocketClient();
    socket.auth = { token: accessToken };

    if (authStatus !== 'authenticated') {
      return;
    }

    const handleConnect = () => {
      dispatch(setSocketStatus('connected'));
    };

    const handleDisconnect = () => {
      dispatch(setSocketStatus('disconnected'));
    };

    const handleConnectError = () => {
      dispatch(setSocketStatus('error'));
    };

    socket.on(SOCKET_LIFECYCLE_EVENTS.CONNECT, handleConnect);
    socket.on(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);
    socket.on(SOCKET_LIFECYCLE_EVENTS.CONNECT_ERROR, handleConnectError);

    if (!socket.connected) {
      dispatch(setSocketStatus('connecting'));
      socket.connect();
    }

    return () => {
      socket.off(SOCKET_LIFECYCLE_EVENTS.CONNECT, handleConnect);
      socket.off(SOCKET_LIFECYCLE_EVENTS.DISCONNECT, handleDisconnect);
      socket.off(SOCKET_LIFECYCLE_EVENTS.CONNECT_ERROR, handleConnectError);
    };
  }, [enabled, authStatus, accessToken, dispatch]);
}
