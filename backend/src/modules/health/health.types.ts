import type { DependencyStatus } from '../../common/types/api.js';

export interface HealthCheckDependencies {
  serviceName: string;
  environment: string;
  checkMongoHealth: () => Promise<DependencyStatus>;
  checkRedisHealth: () => Promise<DependencyStatus>;
}

export interface LivenessCheckResult {
  status: 'ok';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessCheckResult {
  isReady: boolean;
  status: 'ready' | 'not_ready';
  service: string;
  environment: string;
  timestamp: string;
  dependencies: {
    mongodb: DependencyStatus;
    redis: DependencyStatus;
  };
}

export interface HealthServiceContract {
  getLivenessStatus(): LivenessCheckResult;
  getReadinessStatus(): Promise<ReadinessCheckResult>;
}
