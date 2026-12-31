import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { authApi } from '@/features/auth/authApi';
import { setAuthenticatedSession } from '@/features/auth/authSlice';
import * as socketClientModule from '@/services/socket/socketClient';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
import { server } from '../setup';

describe('Authentication State, Session Restoration, Concurrent Refresh, Protected Routes & Socket Lifecycle', () => {
  it('restores authenticated session silently on startup and keeps protected route accessible', async () => {
    server.use(
      http.post(`${API_BASE}/auth/refresh`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Session refreshed successfully',
          data: {
            user: mockAuthenticatedUser,
            accessToken: 'restored-jwt-token',
            csrfToken: 'restored-csrf-token',
          },
        });
      }),
      http.get(`${API_BASE}/auth/me`, ({ request }) => {
        expect(request.headers.get('authorization')).toBe('Bearer restored-jwt-token');
        return HttpResponse.json({
          success: true,
          message: 'Authenticated user retrieved',
          data: { user: mockAuthenticatedUser },
        });
      }),
    );

    const store = setupStore();
    const router = createMemoryRouter(routes, { initialEntries: ['/dashboard'] });

    render(
      <AppProviders store={store}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    expect(
      await screen.findByRole('heading', { name: /Welcome, Alex Rivera/i }),
    ).toBeInTheDocument();
    expect(store.getState().auth.status).toBe('authenticated');
    expect(store.getState().auth.accessToken).toBe('restored-jwt-token');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('redirects unauthenticated users away from protected routes without showing a spurious toast', async () => {
    const store = setupStore();
    const router = createMemoryRouter(routes, { initialEntries: ['/dashboard'] });

    render(
      <AppProviders store={store}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    expect(await screen.findByRole('heading', { name: /Sign in to Voxora/i })).toBeInTheDocument();
    expect(screen.queryByText(/session has expired/i)).not.toBeInTheDocument();
  });

  it('redirects authenticated users away from /login and /register to /dashboard', async () => {
    const store = setupStore();
    store.dispatch(
      setAuthenticatedSession({
        user: mockAuthenticatedUser,
        accessToken: 'valid-token',
        csrfToken: 'valid-csrf',
      }),
    );
    const router = createMemoryRouter(routes, { initialEntries: ['/login'] });

    render(
      <AppProviders store={store}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    expect(
      await screen.findByRole('heading', { name: /Welcome, Alex Rivera/i }),
    ).toBeInTheDocument();
  });

  it('deduplicates concurrent 401 refresh attempts via mutex and retries original requests cleanly', async () => {
    let refreshCallCount = 0;
    let meAttemptCount = 0;

    server.use(
      http.post(`${API_BASE}/auth/refresh`, async () => {
        refreshCallCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return HttpResponse.json({
          success: true,
          message: 'Refreshed',
          data: {
            user: mockAuthenticatedUser,
            accessToken: 'fresh-access-token',
            csrfToken: 'fresh-csrf-token',
          },
        });
      }),
      http.get(`${API_BASE}/auth/me`, ({ request }) => {
        meAttemptCount += 1;
        if (request.headers.get('authorization') === 'Bearer expired-access-token') {
          return HttpResponse.json(
            {
              success: false,
              message: 'Access token has expired',
              error: { code: 'TOKEN_EXPIRED' },
            },
            { status: 401 },
          );
        }
        return HttpResponse.json({
          success: true,
          message: 'OK',
          data: { user: mockAuthenticatedUser },
        });
      }),
    );

    const store = setupStore();
    store.dispatch(
      setAuthenticatedSession({
        user: mockAuthenticatedUser,
        accessToken: 'expired-access-token',
        csrfToken: 'csrf-1',
      }),
    );

    // Fire two concurrent protected requests that both receive 401
    const [res1, res2] = await Promise.all([
      store.dispatch(authApi.endpoints.getMe.initiate(undefined, { forceRefetch: true })).unwrap(),
      store.dispatch(authApi.endpoints.getMe.initiate(undefined, { forceRefetch: true })).unwrap(),
    ]);

    expect(res1.data.user.email).toBe('alex@example.com');
    expect(res2.data.user.email).toBe('alex@example.com');
    expect(refreshCallCount).toBe(1);
    expect(meAttemptCount).toBeGreaterThanOrEqual(2);
    expect(store.getState().auth.accessToken).toBe('fresh-access-token');
  });

  it('connects Socket.IO only when authenticated with in-memory token and disconnects on logout', async () => {
    const user = userEvent.setup();
    const fakeSocket = {
      connected: false,
      auth: {},
      io: { uri: 'http://localhost:4000' },
      connect: vi.fn(() => {
        fakeSocket.connected = true;
      }),
      disconnect: vi.fn(() => {
        fakeSocket.connected = false;
      }),
      on: vi.fn(),
      off: vi.fn(),
    };

    const getSocketSpy = vi
      .spyOn(socketClientModule, 'getSocketClient')
      .mockReturnValue(fakeSocket as unknown as socketClientModule.VoxoraSocket);
    const disconnectSpy = vi
      .spyOn(socketClientModule, 'disconnectSocketClient')
      .mockImplementation(() => {
        fakeSocket.disconnect();
      });

    // Unauthenticated initial state must not connect socket
    const unauthStore = setupStore({
      auth: {
        status: 'unauthenticated',
        user: null,
        accessToken: null,
        csrfToken: null,
        pendingVerification: null,
      },
    });
    const unauthRouter = createMemoryRouter(routes, { initialEntries: ['/login'] });
    const unauthView = render(
      <AppProviders store={unauthStore}>
        <RouterProvider router={unauthRouter} />
      </AppProviders>,
    );
    expect(fakeSocket.connect).not.toHaveBeenCalled();
    unauthView.unmount();

    server.use(
      http.post(`${API_BASE}/auth/logout`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Logged out',
          data: { loggedOut: true },
        });
      }),
    );

    const store = setupStore();
    store.dispatch(
      setAuthenticatedSession({
        user: mockAuthenticatedUser,
        accessToken: 'socket-bearer-jwt',
        csrfToken: 'csrf-token',
      }),
    );

    const router = createMemoryRouter(routes, { initialEntries: ['/dashboard'] });

    render(
      <AppProviders store={store}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    await waitFor(() => {
      expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    });
    expect(fakeSocket.auth).toEqual({ token: 'socket-bearer-jwt' });
    expect(fakeSocket.io.uri).not.toContain('socket-bearer-jwt');

    const signOutButtons = screen.getAllByRole('button', { name: /^Sign out$/i });
    await user.click(signOutButtons[0]!);

    expect(await screen.findByRole('heading', { name: /Sign in to Voxora/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(disconnectSpy).toHaveBeenCalled();
    });
    expect(store.getState().auth.status).toBe('unauthenticated');
    expect(store.getState().auth.accessToken).toBeNull();

    getSocketSpy.mockRestore();
    disconnectSpy.mockRestore();
  });

  it('prevents duplicate toast notifications and mounts one global top-center Toaster', async () => {
    const user = userEvent.setup();

    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'Too many requests. Please try again later.',
            error: { code: 'RATE_LIMIT_EXCEEDED' },
          },
          { status: 429 },
        );
      }),
    );

    const store = setupStore();
    const router = createMemoryRouter(routes, { initialEntries: ['/login'] });

    render(
      <AppProviders store={store}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    await user.type(await screen.findByLabelText(/Email address/i), 'alex@example.com');
    await user.type(screen.getByLabelText(/^Password/i), 'StrongPassword!1');

    // Trigger twice -> stable toast ID prevents multiple duplicate toast elements
    await user.click(screen.getByRole('button', { name: /Sign in/i }));
    await user.click(screen.getByRole('button', { name: /Sign in/i }));

    const matches = await screen.findAllByText(/Too many requests\. Please try again later\./i);
    expect(matches).toHaveLength(1);
  });
});
