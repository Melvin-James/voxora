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
  AUTH_FORGOT_PASSWORD: '/forgot-password',
  AUTH_VERIFY_PASSWORD_RESET_OTP: '/verify-password-reset-otp',
  AUTH_RESEND_PASSWORD_RESET_OTP: '/resend-password-reset-otp',
  AUTH_RESET_PASSWORD: '/reset-password',

  ROOMS_BASE: `${API_V1_PREFIX}/rooms`,
  ROOMS_ROOT: '/',
  ROOMS_JOIN: '/join',
  ROOMS_BY_ID: '/:roomId',
  ROOMS_LEAVE: '/:roomId/membership/me',
  ROOM_POLLS: '/:roomId/polls',
  ROOM_POLL_BY_ID: '/:roomId/polls/:pollId',
  ROOM_POLL_PUBLISH: '/:roomId/polls/:pollId/publish',
  ROOM_POLL_CLOSE: '/:roomId/polls/:pollId/close',
} as const;
