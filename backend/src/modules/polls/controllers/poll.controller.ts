import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../../common/constants/httpStatus.js';
import { sendSuccess } from '../../../common/responses/apiResponse.js';
import { getValidatedRequest } from '../../../common/validation/validateRequest.js';
import { getAuthenticatedUser } from '../../auth/middleware/authenticateHttp.js';
import type { ListRoomPollsResponseDto, PollResponseDto } from '../polls.dtos.js';
import type {
  CreatePollRequestDto,
  EditPollRequestDto,
  ListRoomPollsQueryDto,
  RoomPollItemParamsDto,
  RoomPollsParamsDto,
} from '../polls.validators.js';
import type { PollService } from '../services/poll.service.js';

export class PollController {
  constructor(private readonly pollService: PollService) {}

  public readonly createPoll = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, body } = getValidatedRequest<CreatePollRequestDto, RoomPollsParamsDto>(res);
    const data: PollResponseDto = await this.pollService.createPoll(user, params.roomId, body);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: 'Poll draft created successfully',
      data,
    });
  };

  public readonly listRoomPolls = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, query } = getValidatedRequest<
      undefined,
      RoomPollsParamsDto,
      ListRoomPollsQueryDto
    >(res);
    const data: ListRoomPollsResponseDto = await this.pollService.listRoomPolls(
      user,
      params.roomId,
      query,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Polls retrieved successfully',
      data,
    });
  };

  public readonly getPollDetails = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, RoomPollItemParamsDto>(res);
    const data: PollResponseDto = await this.pollService.getPollDetails(
      user,
      params.roomId,
      params.pollId,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Poll details retrieved successfully',
      data,
    });
  };

  public readonly updateDraftPoll = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, body } = getValidatedRequest<EditPollRequestDto, RoomPollItemParamsDto>(res);
    const data: PollResponseDto = await this.pollService.updateDraftPoll(
      user,
      params.roomId,
      params.pollId,
      body,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Poll draft updated successfully',
      data,
    });
  };

  public readonly publishPoll = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, RoomPollItemParamsDto>(res);
    const data: PollResponseDto = await this.pollService.publishPoll(
      user,
      params.roomId,
      params.pollId,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Poll published successfully',
      data,
    });
  };

  public readonly closePoll = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, RoomPollItemParamsDto>(res);
    const data: PollResponseDto = await this.pollService.closePoll(
      user,
      params.roomId,
      params.pollId,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Poll closed successfully',
      data,
    });
  };
}
