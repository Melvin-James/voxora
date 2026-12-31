import {
  clearAuthSession,
  setAuthenticatedSession,
  setAuthenticatedUser,
  setCsrfToken,
} from '@/features/auth/authSlice';
import { baseApi, runRefreshWithMutex } from '@/services/api/baseApi';
import type {
  ApiSuccessResponse,
  AuthSessionResponseData,
  CsrfTokenResponseData,
  ForgotPasswordResponseData,
  LogoutAllResponseData,
  LogoutResponseData,
  MeResponseData,
  RegisterResponseData,
  ResendVerificationResponseData,
  ResetPasswordResponseData,
  VerifyPasswordResetOtpResponseData,
} from '@/types/api';

export interface RegisterMutationBody {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

export interface VerifyEmailMutationBody {
  email: string;
  otp: string;
}

export interface ResendVerificationMutationBody {
  email: string;
}

export interface LoginMutationBody {
  email: string;
  password: string;
}

export interface ForgotPasswordMutationBody {
  email: string;
}

export interface VerifyPasswordResetOtpMutationBody {
  email: string;
  otp: string;
}

export interface ResendPasswordResetOtpMutationBody {
  email: string;
}

export interface ResetPasswordMutationBody {
  email: string;
  resetToken: string;
  password: string;
  confirmPassword: string;
}

export const authApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getCsrfToken: builder.query<ApiSuccessResponse<CsrfTokenResponseData>, void>({
      query: () => '/auth/csrf',
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(setCsrfToken(data.data.csrfToken));
        } catch {
          // Handled by caller when needed.
        }
      },
    }),

    register: builder.mutation<ApiSuccessResponse<RegisterResponseData>, RegisterMutationBody>({
      query: (body) => ({
        url: '/auth/register',
        method: 'POST',
        body,
      }),
    }),

    verifyEmail: builder.mutation<
      ApiSuccessResponse<AuthSessionResponseData>,
      VerifyEmailMutationBody
    >({
      query: (body) => ({
        url: '/auth/verify-email',
        method: 'POST',
        body,
      }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(
            setAuthenticatedSession({
              user: data.data.user,
              accessToken: data.data.accessToken,
              csrfToken: data.data.csrfToken,
            }),
          );
        } catch {
          // Handled by form error handler.
        }
      },
      invalidatesTags: ['AuthUser'],
    }),

    resendVerification: builder.mutation<
      ApiSuccessResponse<ResendVerificationResponseData>,
      ResendVerificationMutationBody
    >({
      query: (body) => ({
        url: '/auth/resend-verification',
        method: 'POST',
        body,
      }),
    }),

    login: builder.mutation<ApiSuccessResponse<AuthSessionResponseData>, LoginMutationBody>({
      query: (body) => ({
        url: '/auth/login',
        method: 'POST',
        body,
      }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(
            setAuthenticatedSession({
              user: data.data.user,
              accessToken: data.data.accessToken,
              csrfToken: data.data.csrfToken,
            }),
          );
        } catch {
          // Handled by form error handler.
        }
      },
      invalidatesTags: ['AuthUser'],
    }),

    restoreSession: builder.mutation<{ restored: boolean }, void>({
      async queryFn(_arg, api, extraOptions) {
        const restored = await runRefreshWithMutex(api, extraOptions, { silentFailure: true });
        if (!restored) {
          return { data: { restored: false } };
        }

        try {
          await api
            .dispatch(authApi.endpoints.getMe.initiate(undefined, { forceRefetch: true }))
            .unwrap();
          return { data: { restored: true } };
        } catch {
          api.dispatch(clearAuthSession());
          return { data: { restored: false } };
        }
      },
    }),

    getMe: builder.query<ApiSuccessResponse<MeResponseData>, void>({
      query: () => '/auth/me',
      providesTags: ['AuthUser'],
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(setAuthenticatedUser(data.data.user));
        } catch {
          // Handled by baseQueryWithReauth / callers.
        }
      },
    }),

    logout: builder.mutation<ApiSuccessResponse<LogoutResponseData>, void>({
      queryFn: async (_arg, api, _extraOptions, fetchWithBQ) => {
        const state = api.getState() as { auth?: { csrfToken?: string | null } };
        if (!state.auth?.csrfToken) {
          const csrfRes = await fetchWithBQ({ url: '/auth/csrf', method: 'GET' });
          if (!csrfRes.error && csrfRes.data) {
            const csrfBody = csrfRes.data as ApiSuccessResponse<CsrfTokenResponseData>;
            api.dispatch(setCsrfToken(csrfBody.data.csrfToken));
          }
        }

        const result = await fetchWithBQ({ url: '/auth/logout', method: 'POST' });
        api.dispatch(clearAuthSession());
        api.dispatch(baseApi.util.resetApiState());

        if (result.error) {
          return { error: result.error };
        }
        return { data: result.data as ApiSuccessResponse<LogoutResponseData> };
      },
    }),

    logoutAll: builder.mutation<ApiSuccessResponse<LogoutAllResponseData>, void>({
      queryFn: async (_arg, api, _extraOptions, fetchWithBQ) => {
        const state = api.getState() as { auth?: { csrfToken?: string | null } };
        if (!state.auth?.csrfToken) {
          const csrfRes = await fetchWithBQ({ url: '/auth/csrf', method: 'GET' });
          if (!csrfRes.error && csrfRes.data) {
            const csrfBody = csrfRes.data as ApiSuccessResponse<CsrfTokenResponseData>;
            api.dispatch(setCsrfToken(csrfBody.data.csrfToken));
          }
        }

        const result = await fetchWithBQ({ url: '/auth/logout-all', method: 'POST' });
        if (result.error) {
          return { error: result.error };
        }

        api.dispatch(clearAuthSession());
        api.dispatch(baseApi.util.resetApiState());
        return { data: result.data as ApiSuccessResponse<LogoutAllResponseData> };
      },
    }),

    forgotPassword: builder.mutation<
      ApiSuccessResponse<ForgotPasswordResponseData>,
      ForgotPasswordMutationBody
    >({
      query: (body) => ({
        url: '/auth/forgot-password',
        method: 'POST',
        body,
      }),
    }),

    verifyPasswordResetOtp: builder.mutation<
      ApiSuccessResponse<VerifyPasswordResetOtpResponseData>,
      VerifyPasswordResetOtpMutationBody
    >({
      query: (body) => ({
        url: '/auth/verify-password-reset-otp',
        method: 'POST',
        body,
      }),
    }),

    resendPasswordResetOtp: builder.mutation<
      ApiSuccessResponse<ForgotPasswordResponseData>,
      ResendPasswordResetOtpMutationBody
    >({
      query: (body) => ({
        url: '/auth/resend-password-reset-otp',
        method: 'POST',
        body,
      }),
    }),

    resetPassword: builder.mutation<
      ApiSuccessResponse<ResetPasswordResponseData>,
      ResetPasswordMutationBody
    >({
      query: (body) => ({
        url: '/auth/reset-password',
        method: 'POST',
        body,
      }),
    }),
  }),
});

export const {
  useRegisterMutation,
  useVerifyEmailMutation,
  useResendVerificationMutation,
  useLoginMutation,
  useRestoreSessionMutation,
  useGetMeQuery,
  useLogoutMutation,
  useLogoutAllMutation,
  useForgotPasswordMutation,
  useVerifyPasswordResetOtpMutation,
  useResendPasswordResetOtpMutation,
  useResetPasswordMutation,
} = authApi;
