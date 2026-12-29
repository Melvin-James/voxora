import { Router } from 'express';
import { createHealthController } from './health.controller.js';
import type { HealthDependencies } from './health.types.js';

export function createHealthRouter(deps: HealthDependencies): Router {
  const router = Router();
  const controller = createHealthController(deps);

  router.get('/', controller.getLiveness);
  router.get('/ready', controller.getReadiness);

  return router;
}
