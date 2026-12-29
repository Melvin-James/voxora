/**
 * Centralized Socket.IO lifecycle constants and placeholder typed event maps.
 * Feature-specific event names and payload contracts will be introduced with
 * their respective feature branches and documented in docs/SOCKET_EVENTS.md.
 */
export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECTION: 'connection',
  DISCONNECT: 'disconnect',
  ERROR: 'error',
} as const;

export type ClientToServerEvents = Record<string, never>;
export type ServerToClientEvents = Record<string, never>;
export type InterServerEvents = Record<string, never>;

export interface SocketData {
  requestId?: string;
}
