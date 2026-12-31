export const API_V1_PREFIX = '/api/v1';

export const API_ROUTES = {
  HEALTH_BASE: `${API_V1_PREFIX}/health`,
  HEALTH_ROOT: '/',
  HEALTH_LIVE: '/live',
  HEALTH_READY: '/ready',

  AUTH_BASE: `${API_V1_PREFIX}/auth`,
  AUTH_CSRF: '/csrf',
  AUTH_REGISTER: '/register',
  AUTH_VERIFY_EMAIL: '/verify-email',
  AUTH_RESEND_VERIFICATION: '/resend-verification',
  AUTH_LOGIN: '/login',
  AUTH_REFRESH: '/refresh',
  AUTH_LOGOUT: '/logout',
  AUTH_LOGOUT_ALL: '/logout-all',
  AUTH_ME: '/me',
} as const;
