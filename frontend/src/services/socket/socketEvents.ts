export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECTION: 'connection',
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  CONNECT_ERROR: 'connect_error',
  SYSTEM_ERROR: 'system:error',
} as const;

export type SocketConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface SocketSystemErrorPayload {
  code: string;
  message: string;
  retryAfterSeconds?: number;
}

export interface ServerToClientEvents {
  'system:error': (payload: SocketSystemErrorPayload) => void;
}

export type ClientToServerEvents = Record<string, (...args: unknown[]) => void>;
