export interface ChatMessageSenderEntity {
  id: string;
  displayName: string;
}

export interface ChatMessageEntity {
  id: string;
  roomId: string;
  sender: ChatMessageSenderEntity;
  content: string | null;
  clientMessageId: string;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatCursor {
  createdAtMs: number;
  id: string;
}

export interface CreateChatMessageRepoInput {
  roomId: string;
  senderId: string;
  senderDisplayName: string;
  content: string;
  clientMessageId: string;
  now?: Date;
}

export type CreateChatMessageRepoOutcome =
  | { status: 'created'; message: ChatMessageEntity }
  | { status: 'duplicate'; message: ChatMessageEntity };

export interface ListRoomChatMessagesRepoInput {
  roomId: string;
  limit: number;
  cursor?: ChatCursor;
}

export interface ListRoomChatMessagesRepoResult {
  messages: ChatMessageEntity[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface EditChatMessageRepoInput {
  roomId: string;
  messageId: string;
  senderId: string;
  content: string;
  now: Date;
}

export type EditChatMessageRepoOutcome =
  | { status: 'updated'; message: ChatMessageEntity }
  | { status: 'not_found' }
  | { status: 'forbidden' }
  | { status: 'deleted' };

export interface DeleteChatMessageRepoInput {
  roomId: string;
  messageId: string;
  senderId: string;
  now: Date;
}

export type DeleteChatMessageRepoOutcome =
  | { status: 'deleted'; message: ChatMessageEntity }
  | { status: 'already_deleted'; message: ChatMessageEntity }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export interface ChatMessageRepository {
  createMessageIdempotently(
    input: CreateChatMessageRepoInput,
  ): Promise<CreateChatMessageRepoOutcome>;
  listRoomMessages(input: ListRoomChatMessagesRepoInput): Promise<ListRoomChatMessagesRepoResult>;
  editMessage(input: EditChatMessageRepoInput): Promise<EditChatMessageRepoOutcome>;
  softDeleteMessage(input: DeleteChatMessageRepoInput): Promise<DeleteChatMessageRepoOutcome>;
}

export interface RoomPresenceUser {
  userId: string;
  displayName: string;
}

export interface RoomPresenceSnapshot {
  roomId: string;
  onlineCount: number;
  users: RoomPresenceUser[];
}

export interface RoomTypingUser {
  userId: string;
  displayName: string;
}

export interface TypingStartOutcome {
  shouldBroadcast: boolean;
  typingUsers: RoomTypingUser[];
}

export interface ChatEphemeralStateStore {
  addPresenceSocket(
    roomId: string,
    socketId: string,
    user: RoomPresenceUser,
  ): Promise<RoomPresenceSnapshot>;
  removePresenceSocket(roomId: string, socketId: string): Promise<RoomPresenceSnapshot>;
  removePresenceUserFromRoom(roomId: string, userId: string): Promise<RoomPresenceSnapshot>;
  getRoomPresence(roomId: string): Promise<RoomPresenceSnapshot>;
  markTypingStarted(
    roomId: string,
    socketId: string,
    user: RoomTypingUser,
  ): Promise<TypingStartOutcome>;
  markTypingStopped(
    roomId: string,
    userId: string,
    socketId?: string,
  ): Promise<{ changed: boolean; typingUsers: RoomTypingUser[] }>;
  getTypingUsers(roomId: string): Promise<RoomTypingUser[]>;
  clear?(): void;
}

export interface ChatRealtimePublisher {
  publishMessageCreated(message: ChatMessageResponsePayload): Promise<void> | void;
  publishMessageUpdated(message: ChatMessageResponsePayload): Promise<void> | void;
  publishMessageDeleted(payload: {
    roomId: string;
    messageId: string;
    deletedAt: string;
  }): Promise<void> | void;
  clearUserTypingInRoom?(roomId: string, userId: string): Promise<void> | void;
}

export interface ChatMessageResponsePayload {
  id: string;
  roomId: string;
  sender: ChatMessageSenderEntity;
  content: string | null;
  clientMessageId: string;
  deleted: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
