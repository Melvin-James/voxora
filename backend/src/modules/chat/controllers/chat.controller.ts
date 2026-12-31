import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../../common/constants/httpStatus.js';
import { sendSuccess } from '../../../common/responses/apiResponse.js';
import { getValidatedRequest } from '../../../common/validation/validateRequest.js';
import { getAuthenticatedUser } from '../../auth/middleware/authenticateHttp.js';
import type { ChatMessageResponseDto, ListRoomChatMessagesResponseDto } from '../chat.dtos.js';
import type {
  EditChatMessageRequestDto,
  ListChatMessagesQueryDto,
  RoomChatMessageItemParamsDto,
  RoomChatParamsDto,
  SendChatMessageRequestDto,
} from '../chat.validators.js';
import type { ChatService } from '../services/chat.service.js';

export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  public readonly sendMessage = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, body } = getValidatedRequest<SendChatMessageRequestDto, RoomChatParamsDto>(res);
    const result = await this.chatService.sendMessage(user, params.roomId, body);

    sendSuccess(res, {
      statusCode: result.isDuplicate ? HTTP_STATUS.OK : HTTP_STATUS.CREATED,
      message: result.isDuplicate ? 'Message already persisted' : 'Message sent successfully',
      data: result.message,
    });
  };

  public readonly listMessages = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, query } = getValidatedRequest<
      undefined,
      RoomChatParamsDto,
      ListChatMessagesQueryDto
    >(res);
    const data: ListRoomChatMessagesResponseDto = await this.chatService.listMessages(
      user,
      params.roomId,
      query,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Messages retrieved successfully',
      data,
    });
  };

  public readonly editMessage = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, body } = getValidatedRequest<
      EditChatMessageRequestDto,
      RoomChatMessageItemParamsDto
    >(res);
    const data: ChatMessageResponseDto = await this.chatService.editMessage(
      user,
      params.roomId,
      params.messageId,
      body,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Message updated successfully',
      data,
    });
  };

  public readonly deleteMessage = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, RoomChatMessageItemParamsDto>(res);
    const data: ChatMessageResponseDto = await this.chatService.deleteMessage(
      user,
      params.roomId,
      params.messageId,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Message deleted successfully',
      data,
    });
  };
}
