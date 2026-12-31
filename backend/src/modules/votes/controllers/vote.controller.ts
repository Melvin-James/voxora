import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../../common/constants/httpStatus.js';
import { sendSuccess } from '../../../common/responses/apiResponse.js';
import { getValidatedRequest } from '../../../common/validation/validateRequest.js';
import { getAuthenticatedUser } from '../../auth/middleware/authenticateHttp.js';
import type { VoteService } from '../services/vote.service.js';
import type { CastVoteResponseDto, PollResultsResponseDto } from '../votes.dtos.js';
import type { CastVoteRequestDto, VotePollItemParamsDto } from '../votes.validators.js';

export class VoteController {
  constructor(private readonly voteService: VoteService) {}

  public readonly castVote = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params, body } = getValidatedRequest<CastVoteRequestDto, VotePollItemParamsDto>(res);
    const data: CastVoteResponseDto = await this.voteService.castVote(
      user,
      params.roomId,
      params.pollId,
      body,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: 'Vote recorded successfully',
      data,
    });
  };

  public readonly getPollResults = async (_req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(res);
    const { params } = getValidatedRequest<undefined, VotePollItemParamsDto>(res);
    const data: PollResultsResponseDto = await this.voteService.getPollResults(
      user,
      params.roomId,
      params.pollId,
    );

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Poll results retrieved successfully',
      data,
    });
  };
}
