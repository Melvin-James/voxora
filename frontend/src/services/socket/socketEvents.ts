export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  CONNECT_ERROR: 'connect_error',
} as const;

export type SocketConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/**
 * Placeholder event maps for Socket.IO typed client integration.
 * Product-specific polling and chat event contracts will be defined here
 * alongside their feature specifications.
 */
export type ServerToClientEvents = Record<string, never>;
export type ClientToServerEvents = Record<string, never>;
