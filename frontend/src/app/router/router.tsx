import { createBrowserRouter, type RouteObject } from 'react-router';
import { GuestOnlyRoute } from '@/features/auth/components/GuestOnlyRoute';
import { ProtectedRoute } from '@/features/auth/components/ProtectedRoute';
import { AppLayout } from '@/layouts/AppLayout';
import { LandingPage } from '@/pages/LandingPage';
import {
  LazyDashboardPage,
  LazyForgotPasswordPage,
  LazyJoinRoomPage,
  LazyLoginPage,
  LazyNotFoundPage,
  LazyRegisterPage,
  LazyRoomDetailPage,
  LazyRoomsPage,
  LazyStatusPage,
  LazyVerifyEmailPage,
} from './lazyPages';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <AppLayout />,
    children: [
      {
        index: true,
        element: <LandingPage />,
      },
      {
        path: 'status',
        element: <LazyStatusPage />,
      },
      {
        element: <GuestOnlyRoute />,
        children: [
          {
            path: 'register',
            element: <LazyRegisterPage />,
          },
          {
            path: 'verify-email',
            element: <LazyVerifyEmailPage />,
          },
          {
            path: 'login',
            element: <LazyLoginPage />,
          },
          {
            path: 'forgot-password',
            element: <LazyForgotPasswordPage />,
          },
        ],
      },
      {
        element: <ProtectedRoute />,
        children: [
          {
            path: 'dashboard',
            element: <LazyDashboardPage />,
          },
          {
            path: 'rooms',
            element: <LazyRoomsPage />,
          },
          {
            path: 'rooms/join',
            element: <LazyJoinRoomPage />,
          },
          {
            path: 'rooms/:roomId',
            element: <LazyRoomDetailPage />,
          },
        ],
      },
      {
        path: '*',
        element: <LazyNotFoundPage />,
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
