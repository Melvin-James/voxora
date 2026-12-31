import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import type { RoomMembershipReader, RoomRole } from '../../rooms/rooms.types.js';
import {
  toChatMessageResponseDto,
  type ChatMessageResponseDto,
  type ListRoomChatMessagesResponseDto,
} from '../chat.dtos.js';
import type { ChatMessageRepository, ChatRealtimePublisher } from '../chat.types.js';
import type {
  EditChatMessageRequestDto,
  ListChatMessagesQueryDto,
  SendChatMessageRequestDto,
} from '../chat.validators.js';

export interface ChatServiceDeps {
  chatRepository: ChatMessageRepository;
  roomMembershipReader: RoomMembershipReader;
  logger: AppLogger;
  realtimePublisher?: ChatRealtimePublisher;
  nowFn?: () => Date;
}

export interface SendMessageResult {
  message: ChatMessageResponseDto;
  isDuplicate: boolean;
}

export class ChatService {
  private readonly chatRepository: ChatMessageRepository;
  private readonly roomMembershipReader: RoomMembershipReader;
  private readonly logger: AppLogger;
  private readonly realtimePublisher?: ChatRealtimePublisher;
  private readonly nowFn: () => Date;

  constructor(deps: ChatServiceDeps) {
    this.chatRepository = deps.chatRepository;
    this.roomMembershipReader = deps.roomMembershipReader;
    this.logger = deps.logger;
    this.realtimePublisher = deps.realtimePublisher;
    this.nowFn = deps.nowFn ?? (() => new Date());
  }

  private async requireRoomRole(roomId: string, userId: string): Promise<RoomRole> {
    const role = await this.roomMembershipReader.findMembershipRole(roomId, userId);
    if (!role) {
      throw new ForbiddenError(
        'You do not have access to this room',
        ERROR_CODES.ROOM_ACCESS_DENIED,
      );
    }
    return role;
  }

  public async sendMessage(
    user: AuthenticatedUser,
    roomId: string,
    input: SendChatMessageRequestDto,
  ): Promise<SendMessageResult> {
    await this.requireRoomRole(roomId, user.userId);

    const outcome = await this.chatRepository.createMessageIdempotently({
      roomId,
      senderId: user.userId,
      senderDisplayName: user.displayName,
      content: input.content,
      clientMessageId: input.clientMessageId,
      now: this.nowFn(),
    });

    const dto = toChatMessageResponseDto(outcome.message);

    try {
      await this.realtimePublisher?.clearUserTypingInRoom?.(roomId, user.userId);
    } catch (error) {
      this.logger.warn(
        { userId: user.userId, roomId, err: error },
        'Failed to clear sender typing indicator after message send',
      );
    }

    if (outcome.status === 'created') {
      this.logger.info(
        { userId: user.userId, roomId, messageId: dto.id },
        'Chat message persisted',
      );
      try {
        await this.realtimePublisher?.publishMessageCreated(dto);
      } catch (error) {
        this.logger.warn(
          { userId: user.userId, roomId, messageId: dto.id, err: error },
          'Failed to broadcast created chat message',
        );
      }
    }

    return {
      message: dto,
      isDuplicate: outcome.status === 'duplicate',
    };
  }

  public async listMessages(
    user: AuthenticatedUser,
    roomId: string,
    query: ListChatMessagesQueryDto,
  ): Promise<ListRoomChatMessagesResponseDto> {
    await this.requireRoomRole(roomId, user.userId);

    const result = await this.chatRepository.listRoomMessages({
      roomId,
      limit: query.limit,
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });

    return {
      messages: result.messages.map(toChatMessageResponseDto),
      pagination: {
        limit: query.limit,
        hasMore: result.hasMore,
        nextCursor: result.nextCursor,
      },
    };
  }

  public async editMessage(
    user: AuthenticatedUser,
    roomId: string,
    messageId: string,
    input: EditChatMessageRequestDto,
  ): Promise<ChatMessageResponseDto> {
    await this.requireRoomRole(roomId, user.userId);

    const outcome = await this.chatRepository.editMessage({
      roomId,
      messageId,
      senderId: user.userId,
      content: input.content,
      now: this.nowFn(),
    });

    if (outcome.status === 'not_found') {
      throw new NotFoundError('Chat message not found', ERROR_CODES.CHAT_MESSAGE_NOT_FOUND);
    }
    if (outcome.status === 'forbidden') {
      throw new ForbiddenError(
        'Only the message author can edit this message',
        ERROR_CODES.FORBIDDEN,
      );
    }
    if (outcome.status === 'deleted') {
      throw new ConflictError(
        'Deleted messages cannot be edited',
        ERROR_CODES.CHAT_MESSAGE_DELETED,
      );
    }

    const dto = toChatMessageResponseDto(outcome.message);
    this.logger.info({ userId: user.userId, roomId, messageId: dto.id }, 'Chat message edited');

    try {
      await this.realtimePublisher?.publishMessageUpdated(dto);
    } catch (error) {
      this.logger.warn(
        { userId: user.userId, roomId, messageId: dto.id, err: error },
        'Failed to broadcast updated chat message',
      );
    }

    return dto;
  }

  public async deleteMessage(
    user: AuthenticatedUser,
    roomId: string,
    messageId: string,
  ): Promise<ChatMessageResponseDto> {
    await this.requireRoomRole(roomId, user.userId);

    const outcome = await this.chatRepository.softDeleteMessage({
      roomId,
      messageId,
      senderId: user.userId,
      now: this.nowFn(),
    });

    if (outcome.status === 'not_found') {
      throw new NotFoundError('Chat message not found', ERROR_CODES.CHAT_MESSAGE_NOT_FOUND);
    }
    if (outcome.status === 'forbidden') {
      throw new ForbiddenError(
        'Only the message author can delete this message',
        ERROR_CODES.FORBIDDEN,
      );
    }

    const dto = toChatMessageResponseDto(outcome.message);

    if (outcome.status === 'deleted' && dto.deletedAt) {
      this.logger.info(
        { userId: user.userId, roomId, messageId: dto.id },
        'Chat message soft-deleted',
      );
      try {
        await this.realtimePublisher?.publishMessageDeleted({
          roomId,
          messageId: dto.id,
          deletedAt: dto.deletedAt,
        });
      } catch (error) {
        this.logger.warn(
          { userId: user.userId, roomId, messageId: dto.id, err: error },
          'Failed to broadcast deleted chat message',
        );
      }
    }

    return dto;
  }
}
