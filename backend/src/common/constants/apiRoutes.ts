export const API_V1_PREFIX = '/api/v1';

export const API_ROUTES = {
  HEALTH_BASE: `${API_V1_PREFIX}/health`,
  HEALTH_ROOT: '/',
  HEALTH_LIVE: '/live',
  HEALTH_READY: '/ready',
} as const;
