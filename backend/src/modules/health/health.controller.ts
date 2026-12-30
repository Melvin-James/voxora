import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../common/constants/httpStatus.js';
import { sendSuccess } from '../../common/responses/apiResponse.js';
import { toHealthLivenessResponseDto, toHealthReadinessResponseDto } from './health.dtos.js';
import type { HealthServiceContract } from './health.types.js';

export class HealthController {
  constructor(private readonly healthService: HealthServiceContract) {}

  public readonly getLiveness = (_req: Request, res: Response): void => {
    const result = this.healthService.getLivenessStatus();
    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Service is healthy',
      data: toHealthLivenessResponseDto(result),
    });
  };

  public readonly getReadiness = async (_req: Request, res: Response): Promise<void> => {
    const result = await this.healthService.getReadinessStatus();
    sendSuccess(res, {
      statusCode: result.isReady ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE,
      message: result.isReady
        ? 'Service dependencies are ready'
        : 'Service dependencies are not ready',
      data: toHealthReadinessResponseDto(result),
    });
  };
}
