import type { DependencyStatus } from '../../common/types/api.js';

export interface LivenessPayload {
  status: 'ok';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessPayload {
  status: 'ready' | 'not_ready';
  service: string;
  environment: string;
  timestamp: string;
  dependencies: {
    mongodb: DependencyStatus;
    redis: DependencyStatus;
  };
}

export interface HealthDependencies {
  serviceName: string;
  environment: string;
  checkMongoHealth: () => Promise<DependencyStatus>;
  checkRedisHealth: () => Promise<DependencyStatus>;
}
