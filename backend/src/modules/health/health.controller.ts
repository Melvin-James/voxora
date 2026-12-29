import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../common/constants/httpStatus.js';
import { sendSuccess } from '../../common/responses/apiResponse.js';
import { getLivenessStatus, getReadinessStatus } from './health.service.js';
import type { HealthDependencies } from './health.types.js';

export function createHealthController(deps: HealthDependencies) {
  return {
    getLiveness(_req: Request, res: Response): void {
      const payload = getLivenessStatus(deps.serviceName, deps.environment);
      sendSuccess(res, {
        statusCode: HTTP_STATUS.OK,
        message: 'Service is healthy',
        data: payload,
      });
    },

    async getReadiness(_req: Request, res: Response): Promise<void> {
      const { isReady, payload } = await getReadinessStatus(deps);
      sendSuccess(res, {
        statusCode: isReady ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE,
        message: isReady ? 'Service dependencies are ready' : 'Service dependencies are not ready',
        data: payload,
      });
    },
  };
}
