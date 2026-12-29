import type { HealthDependencies, LivenessPayload, ReadinessPayload } from './health.types.js';

export function getLivenessStatus(serviceName: string, environment: string): LivenessPayload {
  return {
    status: 'ok',
    service: serviceName,
    environment,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };
}

export async function getReadinessStatus(
  deps: HealthDependencies,
): Promise<{ isReady: boolean; payload: ReadinessPayload }> {
  const [mongodb, redis] = await Promise.all([deps.checkMongoHealth(), deps.checkRedisHealth()]);

  const isReady = mongodb.status === 'up' && redis.status === 'up';

  return {
    isReady,
    payload: {
      status: isReady ? 'ready' : 'not_ready',
      service: deps.serviceName,
      environment: deps.environment,
      timestamp: new Date().toISOString(),
      dependencies: {
        mongodb,
        redis,
      },
    },
  };
}
