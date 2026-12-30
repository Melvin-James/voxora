import { Router } from 'express';
import { API_ROUTES } from '../../common/constants/apiRoutes.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import type { HealthCheckDependencies } from './health.types.js';

export function createHealthRouter(deps: HealthCheckDependencies): Router {
  const router = Router();
  const healthService = new HealthService(deps);
  const controller = new HealthController(healthService);

  router.get(API_ROUTES.HEALTH_ROOT, controller.getLiveness);
  router.get(API_ROUTES.HEALTH_LIVE, controller.getLiveness);
  router.get(API_ROUTES.HEALTH_READY, controller.getReadiness);

  return router;
}
