import { Suspense, lazy } from 'react';
import { RouteFallback } from '@/components/atoms/RouteFallback';

const StatusPage = lazy(() =>
  import('@/pages/StatusPage').then((module) => ({ default: module.StatusPage })),
);

const NotFoundPage = lazy(() =>
  import('@/pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

export function LazyStatusPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <StatusPage />
    </Suspense>
  );
}

export function LazyNotFoundPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <NotFoundPage />
    </Suspense>
  );
}
