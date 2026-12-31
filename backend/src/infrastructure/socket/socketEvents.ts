import type { AuthenticatedUser } from '../../modules/auth/auth.types.js';

/**
 * Centralized Socket.IO lifecycle & domain event constants and typed event maps.
 */
export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECTION: 'connection',
  DISCONNECT: 'disconnect',
  ERROR: 'error',
  SYSTEM_ERROR: 'system:error',
} as const;

export const SOCKET_ROOM_EVENTS = {
  JOIN: 'room:join',
  LEAVE: 'room:leave',
  ERROR: 'room:error',
} as const;

export const SOCKET_POLL_EVENTS = {
  RESULTS_UPDATED: 'poll:results:updated',
} as const;

export function getRoomSocketChannel(roomId: string): string {
  return `room:${roomId}`;
}

export function getUserSocketChannel(userId: string): string {
  return `user:${userId}`;
}

export interface SocketSystemErrorPayload {
  code: string;
  message: string;
  retryAfterSeconds?: number;
}

export interface SocketRoomErrorPayload {
  code: string;
  message: string;
  roomId?: string;
}

export interface SocketRoomPayload {
  roomId: string;
}

export type SocketRoomAck =
  { ok: true; roomId: string } | { ok: false; error: { code: string; message: string } };

export interface SocketPollResultOptionPayload {
  optionId: string;
  text: string;
  votes: number;
  percentage: number;
}

export interface SocketPollResultsUpdatedPayload {
  pollId: string;
  roomId: string;
  status: 'draft' | 'active' | 'closed';
  resultVersion: number;
  totalVotes: number;
  options: SocketPollResultOptionPayload[];
  updatedAt: string;
}

export interface ClientToServerEvents {
  'room:join': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
  'room:leave': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
}

export interface ServerToClientEvents {
  'system:error': (payload: SocketSystemErrorPayload) => void;
  'room:error': (payload: SocketRoomErrorPayload) => void;
  'poll:results:updated': (payload: SocketPollResultsUpdatedPayload) => void;
}

export type InterServerEvents = Record<string, never>;

export interface SocketData {
  requestId: string;
  user: AuthenticatedUser;
}
