import type { DependencyStatus } from '../../common/types/api.js';
import type {
  HealthCheckDependencies,
  HealthServiceContract,
  LivenessCheckResult,
  ReadinessCheckResult,
} from './health.types.js';

async function runHealthProbe(probe: () => Promise<DependencyStatus>): Promise<DependencyStatus> {
  try {
    return await probe();
  } catch (error) {
    return {
      status: 'down',
      detail: error instanceof Error ? error.message : 'Dependency health check failed',
    };
  }
}

export class HealthService implements HealthServiceContract {
  constructor(private readonly deps: HealthCheckDependencies) {}

  public getLivenessStatus(): LivenessCheckResult {
    return {
      status: 'ok',
      service: this.deps.serviceName,
      environment: this.deps.environment,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  public async getReadinessStatus(): Promise<ReadinessCheckResult> {
    const [mongodb, redis] = await Promise.all([
      runHealthProbe(this.deps.checkMongoHealth),
      runHealthProbe(this.deps.checkRedisHealth),
    ]);

    const isReady = mongodb.status === 'up' && redis.status === 'up';

    return {
      isReady,
      status: isReady ? 'ready' : 'not_ready',
      service: this.deps.serviceName,
      environment: this.deps.environment,
      timestamp: new Date().toISOString(),
      dependencies: {
        mongodb,
        redis,
      },
    };
  }
}
