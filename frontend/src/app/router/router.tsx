import { createBrowserRouter, type RouteObject } from 'react-router';
import { AppLayout } from '@/layouts/AppLayout';
import { LandingPage } from '@/pages/LandingPage';
import { LazyNotFoundPage, LazyStatusPage } from './lazyPages';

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
        path: '*',
        element: <LazyNotFoundPage />,
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
