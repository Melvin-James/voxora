import type { AuthenticatedUser } from '../../modules/auth/auth.types.js';

/**
 * Centralized Socket.IO lifecycle constants and typed event maps.
 */
export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECTION: 'connection',
  DISCONNECT: 'disconnect',
  ERROR: 'error',
  SYSTEM_ERROR: 'system:error',
} as const;

export interface SocketSystemErrorPayload {
  code: string;
  message: string;
  retryAfterSeconds?: number;
}

export type ClientToServerEvents = Record<string, (...args: unknown[]) => void>;

export interface ServerToClientEvents {
  'system:error': (payload: SocketSystemErrorPayload) => void;
}

export type InterServerEvents = Record<string, never>;

export interface SocketData {
  requestId: string;
  user: AuthenticatedUser;
}
