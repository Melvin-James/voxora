import {
  createApi,
  fetchBaseQuery,
  type BaseQueryFn,
  type FetchArgs,
  type FetchBaseQueryError,
} from '@reduxjs/toolkit/query/react';
import { env } from '@/app/config/env';
import {
  clearAuthSession,
  setAuthenticatedSession,
  setAuthStatus,
  setCsrfToken,
  type AuthState,
} from '@/features/auth/authSlice';
import { notifyError, TOAST_IDS } from '@/lib/toast';
import type {
  ApiSuccessResponse,
  AuthSessionResponseData,
  CsrfTokenResponseData,
  HealthStatusData,
} from '@/types/api';

interface RootStateWithAuth {
  auth?: AuthState;
}

const NON_REFRESHABLE_PATHS = new Set([
  '/auth/csrf',
  '/auth/register',
  '/auth/verify-email',
  '/auth/resend-verification',
  '/auth/login',
  '/auth/refresh',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/verify-password-reset-otp',
  '/auth/resend-password-reset-otp',
  '/auth/reset-password',
]);

function extractRequestUrl(args: string | FetchArgs): string {
  return typeof args === 'string' ? args : args.url;
}

function shouldSkipRefresh(args: string | FetchArgs): boolean {
  const url = extractRequestUrl(args);
  for (const path of NON_REFRESHABLE_PATHS) {
    if (url === path || url.startsWith(`${path}?`)) {
      return true;
    }
  }
  return false;
}

const rawBaseQuery = fetchBaseQuery({
  baseUrl: env.apiBaseUrl,
  credentials: 'include',
  prepareHeaders: (headers, { getState }) => {
    const state = getState() as RootStateWithAuth;
    const accessToken = state.auth?.accessToken;
    const csrfToken = state.auth?.csrfToken;

    if (accessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${accessToken}`);
    }
    if (csrfToken && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrfToken);
    }

    return headers;
  },
});

type ApiContext = Parameters<BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError>>[1];
type ApiExtraOptions = Parameters<BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError>>[2];

const inFlightRefreshByDispatch = new WeakMap<object, Promise<boolean>>();

export async function runRefreshWithMutex(
  api: ApiContext,
  extraOptions: ApiExtraOptions,
  options?: { silentFailure?: boolean },
): Promise<boolean> {
  const dispatchKey = api.dispatch as object;
  const existing = inFlightRefreshByDispatch.get(dispatchKey);
  if (existing) {
    return existing;
  }

  const refreshPromise = (async (): Promise<boolean> => {
    const stateBefore = api.getState() as RootStateWithAuth;
    const wasAuthenticated = stateBefore.auth?.status === 'authenticated';

    if (wasAuthenticated) {
      api.dispatch(setAuthStatus('refreshing'));
    }

    if (!stateBefore.auth?.csrfToken) {
      const csrfResult = await rawBaseQuery(
        { url: '/auth/csrf', method: 'GET' },
        api,
        extraOptions,
      );
      if (csrfResult.error || !csrfResult.data) {
        api.dispatch(clearAuthSession());
        if (!options?.silentFailure && wasAuthenticated) {
          notifyError('Your session has expired. Please sign in again.', {
            id: TOAST_IDS.SESSION_EXPIRED,
          });
        }
        return false;
      }

      const csrfBody = csrfResult.data as ApiSuccessResponse<CsrfTokenResponseData>;
      api.dispatch(setCsrfToken(csrfBody.data.csrfToken));
    }

    const refreshResult = await rawBaseQuery(
      { url: '/auth/refresh', method: 'POST' },
      api,
      extraOptions,
    );

    if (refreshResult.data && !refreshResult.error) {
      const sessionBody = refreshResult.data as ApiSuccessResponse<AuthSessionResponseData>;
      api.dispatch(
        setAuthenticatedSession({
          user: sessionBody.data.user,
          accessToken: sessionBody.data.accessToken,
          csrfToken: sessionBody.data.csrfToken,
        }),
      );
      return true;
    }

    api.dispatch(clearAuthSession());
    if (!options?.silentFailure && wasAuthenticated) {
      notifyError('Your session has expired. Please sign in again.', {
        id: TOAST_IDS.SESSION_EXPIRED,
      });
    }
    return false;
  })().finally(() => {
    inFlightRefreshByDispatch.delete(dispatchKey);
  });

  inFlightRefreshByDispatch.set(dispatchKey, refreshPromise);
  return refreshPromise;
}

const baseQueryWithReauth: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = async (
  args,
  api,
  extraOptions,
) => {
  let result = await rawBaseQuery(args, api, extraOptions);

  if (result.error?.status === 401 && !shouldSkipRefresh(args)) {
    const refreshed = await runRefreshWithMutex(api, extraOptions, { silentFailure: false });
    if (refreshed) {
      result = await rawBaseQuery(args, api, extraOptions);
    }
  }

  return result;
};

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithReauth,
  tagTypes: ['Health', 'AuthUser', 'Rooms', 'Polls', 'ChatMessages'],
  endpoints: (builder) => ({
    getHealthStatus: builder.query<ApiSuccessResponse<HealthStatusData>, void>({
      query: () => '/health',
      providesTags: ['Health'],
    }),
  }),
});

export const { useGetHealthStatusQuery } = baseApi;
