import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../../common/constants/httpStatus.js';
import { sendSuccess } from '../../../common/responses/apiResponse.js';
import { getValidatedRequest } from '../../../common/validation/validateRequest.js';
import { getAuthenticatedUser } from '../../auth/middleware/authenticateHttp.js';
import type {
  JoinRoomResponseDto,
  LeaveRoomResponseDto,
  ListMyRoomsResponseDto,
  RoomDetailResponseDto,
} from '../rooms.dtos.js';
import type {
  CreateRoomRequestDto,
  GetRoomParamsDto,
  JoinRoomRequestDto,
} from '../rooms.validators.js';
import type { RoomService } from '../services/room.service.js';

export class RoomController {
  constructor(private readonly roomService: RoomService) {}

  public readonly createRoom = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { body } = getValidatedRequest<CreateRoomRequestDto>(res);
    const data: RoomDetailResponseDto = await this.roomService.createRoom(user, body);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: 'Room created successfully',
      data,
    });
  };

  public readonly listMyRooms = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const data: ListMyRoomsResponseDto = await this.roomService.listMyRooms(user);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Rooms retrieved successfully',
      data,
    });
  };

  public readonly getRoomDetails = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, GetRoomParamsDto>(res);
    const data: RoomDetailResponseDto = await this.roomService.getRoomDetails(user, params);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Room details retrieved successfully',
      data,
    });
  };

  public readonly joinRoom = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { body } = getValidatedRequest<JoinRoomRequestDto>(res);
    const data: JoinRoomResponseDto = await this.roomService.joinRoom(user, body);

    sendSuccess(res, {
      statusCode: data.alreadyMember ? HTTP_STATUS.OK : HTTP_STATUS.CREATED,
      message: data.alreadyMember
        ? 'You are already a member of this room'
        : 'Joined room successfully',
      data,
    });
  };

  public readonly leaveRoom = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, GetRoomParamsDto>(res);
    const data: LeaveRoomResponseDto = await this.roomService.leaveRoom(user, params);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: data.deletedRoom
        ? 'You left and the empty room was deleted'
        : 'Left room successfully',
      data,
    });
  };
}
