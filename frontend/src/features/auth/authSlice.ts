import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { AuthUser } from '@/types/api';

export type AuthStatus = 'initializing' | 'authenticated' | 'unauthenticated' | 'refreshing';

export interface PendingVerificationContext {
  email: string;
  maskedEmail: string;
  expiresAtMs: number;
  resendAvailableAtMs: number;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  accessToken: string | null;
  csrfToken: string | null;
  pendingVerification: PendingVerificationContext | null;
}

const initialState: AuthState = {
  status: 'initializing',
  user: null,
  accessToken: null,
  csrfToken: null,
  pendingVerification: null,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthStatus(state, action: PayloadAction<AuthStatus>) {
      state.status = action.payload;
    },
    setCsrfToken(state, action: PayloadAction<string>) {
      state.csrfToken = action.payload;
    },
    setAuthenticatedSession(
      state,
      action: PayloadAction<{ user: AuthUser; accessToken: string; csrfToken: string }>,
    ) {
      state.status = 'authenticated';
      state.user = action.payload.user;
      state.accessToken = action.payload.accessToken;
      state.csrfToken = action.payload.csrfToken;
      state.pendingVerification = null;
    },
    setAuthenticatedUser(state, action: PayloadAction<AuthUser>) {
      state.user = action.payload;
    },
    setPendingVerification(state, action: PayloadAction<PendingVerificationContext>) {
      state.pendingVerification = action.payload;
    },
    updatePendingResendWindow(
      state,
      action: PayloadAction<{ resendAvailableAtMs: number; expiresAtMs?: number }>,
    ) {
      if (state.pendingVerification) {
        state.pendingVerification.resendAvailableAtMs = action.payload.resendAvailableAtMs;
        if (action.payload.expiresAtMs !== undefined) {
          state.pendingVerification.expiresAtMs = action.payload.expiresAtMs;
        }
      }
    },
    clearPendingVerification(state) {
      state.pendingVerification = null;
    },
    clearAuthSession(state) {
      state.status = 'unauthenticated';
      state.user = null;
      state.accessToken = null;
      state.csrfToken = null;
    },
  },
});

export const {
  setAuthStatus,
  setCsrfToken,
  setAuthenticatedSession,
  setAuthenticatedUser,
  setPendingVerification,
  updatePendingResendWindow,
  clearPendingVerification,
  clearAuthSession,
} = authSlice.actions;

export const authReducer = authSlice.reducer;
