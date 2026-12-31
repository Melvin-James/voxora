import type { ChatMessage, ChatPresenceUser, ChatTypingUser, PollStatus } from '@/types/api';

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

export const SOCKET_CHAT_EVENTS = {
  MESSAGE_SEND: 'chat:message:send',
  MESSAGE_NEW: 'chat:message:new',
  MESSAGE_EDIT: 'chat:message:edit',
  MESSAGE_UPDATED: 'chat:message:updated',
  MESSAGE_DELETE: 'chat:message:delete',
  MESSAGE_DELETED: 'chat:message:deleted',
  TYPING_START: 'chat:typing:start',
  TYPING_STOP: 'chat:typing:stop',
  TYPING_UPDATE: 'chat:typing:update',
  PRESENCE_UPDATE: 'chat:presence:update',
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

export interface SocketChatSendPayload {
  roomId: string;
  content: string;
  clientMessageId: string;
}

export interface SocketChatEditPayload {
  roomId: string;
  messageId: string;
  content: string;
}

export interface SocketChatDeletePayload {
  roomId: string;
  messageId: string;
}

export interface SocketChatTypingPayload {
  roomId: string;
}

export type SocketChatAck<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        retryAfterSeconds?: number;
        details?: unknown;
      };
    };

export interface SocketChatMessageNewPayload {
  message: ChatMessage;
}

export interface SocketChatMessageUpdatedPayload {
  message: ChatMessage;
}

export interface SocketChatMessageDeletedPayload {
  roomId: string;
  messageId: string;
  deletedAt: string;
}

export interface SocketChatTypingUpdatePayload {
  roomId: string;
  typingUsers: ChatTypingUser[];
}

export interface SocketChatPresenceUpdatePayload {
  roomId: string;
  onlineCount: number;
  users: ChatPresenceUser[];
}

export interface ServerToClientEvents {
  'system:error': (payload: SocketSystemErrorPayload) => void;
  'room:error': (payload: SocketRoomErrorPayload) => void;
  'poll:results:updated': (payload: SocketPollResultsUpdatedPayload) => void;
  'chat:message:new': (payload: SocketChatMessageNewPayload) => void;
  'chat:message:updated': (payload: SocketChatMessageUpdatedPayload) => void;
  'chat:message:deleted': (payload: SocketChatMessageDeletedPayload) => void;
  'chat:typing:update': (payload: SocketChatTypingUpdatePayload) => void;
  'chat:presence:update': (payload: SocketChatPresenceUpdatePayload) => void;
}

export interface ClientToServerEvents {
  'room:join': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
  'room:leave': (payload: SocketRoomPayload, ack?: (response: SocketRoomAck) => void) => void;
  'chat:message:send': (
    payload: SocketChatSendPayload,
    ack?: (response: SocketChatAck<ChatMessage>) => void,
  ) => void;
  'chat:message:edit': (
    payload: SocketChatEditPayload,
    ack?: (response: SocketChatAck<ChatMessage>) => void,
  ) => void;
  'chat:message:delete': (
    payload: SocketChatDeletePayload,
    ack?: (response: SocketChatAck<ChatMessage>) => void,
  ) => void;
  'chat:typing:start': (payload: SocketChatTypingPayload) => void;
  'chat:typing:stop': (payload: SocketChatTypingPayload) => void;
}
