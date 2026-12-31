import type { PollStatus } from '@/types/api';

export const SOCKET_LIFECYCLE_EVENTS = {
  CONNECTION: 'connection',
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',
  CONNECT_ERROR: 'connect_error',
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

export type SocketConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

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
  status: PollStatus;
  resultVersion: number;
  totalVotes: number;
  options: SocketPollResultOptionPayload[];
  updatedAt: string;
}

export interface ServerToClientEvents {
  'system:error': (payload: SocketSystemErrorPayload) => void;
  'room:error': (payload: SocketRoomErrorPayload) => void;
  'poll:results:updated': (payload: SocketPollResultsUpdatedPayload) => void;
}

export interface ClientToServerEvents {
  'room:join': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
  'room:leave': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
}
