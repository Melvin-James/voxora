import { describe, expect, it } from 'vitest';
import {
  toHealthLivenessResponseDto,
  toHealthReadinessResponseDto,
} from '../../src/modules/health/health.dtos.js';
import { HealthService } from '../../src/modules/health/health.service.js';

describe('HealthService & DTO mappers', () => {
  it('returns liveness result and maps it to HealthLivenessResponseDto', () => {
    const service = new HealthService({
      serviceName: 'voxora-backend',
      environment: 'test',
      checkMongoHealth: async () => ({ status: 'down' }),
      checkRedisHealth: async () => ({ status: 'not_configured' }),
    });

    const result = service.getLivenessStatus();
    const dto = toHealthLivenessResponseDto(result);

    expect(dto.status).toBe('ok');
    expect(dto.service).toBe('voxora-backend');
    expect(dto.environment).toBe('test');
    expect(typeof dto.uptimeSeconds).toBe('number');
    expect(Number.isNaN(Date.parse(dto.timestamp))).toBe(false);
  });

  it('reports ready when all dependency probes return up', async () => {
    const service = new HealthService({
      serviceName: 'voxora-backend',
      environment: 'test',
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
    });

    const result = await service.getReadinessStatus();
    expect(result.isReady).toBe(true);

    const dto = toHealthReadinessResponseDto(result);
    expect(dto).toMatchObject({
      status: 'ready',
      service: 'voxora-backend',
      environment: 'test',
      dependencies: {
        mongodb: { status: 'up' },
        redis: { status: 'up' },
      },
    });
  });

  it('reports not_ready and maps rejected dependency probes safely without throwing', async () => {
    const service = new HealthService({
      serviceName: 'voxora-backend',
      environment: 'test',
      checkMongoHealth: async () => {
        throw new Error('Mongo selection timed out');
      },
      checkRedisHealth: async () => ({ status: 'up' }),
    });

    const result = await service.getReadinessStatus();
    expect(result.isReady).toBe(false);

    const dto = toHealthReadinessResponseDto(result);
    expect(dto).toMatchObject({
      status: 'not_ready',
      dependencies: {
        mongodb: { status: 'down', detail: 'Mongo selection timed out' },
        redis: { status: 'up' },
      },
    });
  });
});
