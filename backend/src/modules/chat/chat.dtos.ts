import type {
  ChatMessageEntity,
  ChatMessageResponsePayload,
  ChatMessageSenderEntity,
} from './chat.types.js';

export type ChatMessageResponseDto = ChatMessageResponsePayload;

export interface ListRoomChatMessagesResponseDto {
  messages: ChatMessageResponseDto[];
  pagination: {
    limit: number;
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export interface ChatPresenceUserDto {
  userId: string;
  displayName: string;
}

export interface ChatPresenceUpdateDto {
  roomId: string;
  onlineCount: number;
  users: ChatPresenceUserDto[];
}

export function toChatMessageResponseDto(message: ChatMessageEntity): ChatMessageResponseDto {
  const isDeleted = message.deletedAt !== null;
  const sender: ChatMessageSenderEntity = {
    id: message.sender.id,
    displayName: message.sender.displayName,
  };

  return {
    id: message.id,
    roomId: message.roomId,
    sender,
    content: isDeleted ? null : message.content,
    clientMessageId: message.clientMessageId,
    deleted: isDeleted,
    editedAt: message.editedAt ? message.editedAt.toISOString() : null,
    deletedAt: message.deletedAt ? message.deletedAt.toISOString() : null,
    createdAt: message.createdAt.toISOString(),
    updatedAt: message.updatedAt.toISOString(),
  };
}
