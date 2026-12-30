import type { DependencyState } from '../../common/types/api.js';
import type { LivenessCheckResult, ReadinessCheckResult } from './health.types.js';

export interface DependencyHealthResponseDto {
  status: DependencyState;
  detail?: string;
}

export interface HealthLivenessResponseDto {
  status: 'ok';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface HealthReadinessResponseDto {
  status: 'ready' | 'not_ready';
  service: string;
  environment: string;
  timestamp: string;
  dependencies: {
    mongodb: DependencyHealthResponseDto;
    redis: DependencyHealthResponseDto;
  };
}

export function toHealthLivenessResponseDto(
  result: LivenessCheckResult,
): HealthLivenessResponseDto {
  return {
    status: result.status,
    service: result.service,
    environment: result.environment,
    uptimeSeconds: result.uptimeSeconds,
    timestamp: result.timestamp,
  };
}

export function toHealthReadinessResponseDto(
  result: ReadinessCheckResult,
): HealthReadinessResponseDto {
  return {
    status: result.status,
    service: result.service,
    environment: result.environment,
    timestamp: result.timestamp,
    dependencies: {
      mongodb: {
        status: result.dependencies.mongodb.status,
        ...(result.dependencies.mongodb.detail !== undefined
          ? { detail: result.dependencies.mongodb.detail }
          : {}),
      },
      redis: {
        status: result.dependencies.redis.status,
        ...(result.dependencies.redis.detail !== undefined
          ? { detail: result.dependencies.redis.detail }
          : {}),
      },
    },
  };
}
