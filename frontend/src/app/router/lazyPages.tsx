import { Suspense, lazy } from 'react';
import { RouteFallback } from '@/components/atoms/RouteFallback';

const StatusPage = lazy(() =>
  import('@/pages/StatusPage').then((module) => ({ default: module.StatusPage })),
);

const NotFoundPage = lazy(() =>
  import('@/pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

const RegisterPage = lazy(() =>
  import('@/pages/RegisterPage').then((module) => ({ default: module.RegisterPage })),
);

const VerifyEmailPage = lazy(() =>
  import('@/pages/VerifyEmailPage').then((module) => ({ default: module.VerifyEmailPage })),
);

const LoginPage = lazy(() =>
  import('@/pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);

const ForgotPasswordPage = lazy(() =>
  import('@/pages/ForgotPasswordPage').then((module) => ({ default: module.ForgotPasswordPage })),
);

const DashboardPage = lazy(() =>
  import('@/pages/DashboardPage').then((module) => ({ default: module.DashboardPage })),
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

export function LazyRegisterPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <RegisterPage />
    </Suspense>
  );
}

export function LazyVerifyEmailPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <VerifyEmailPage />
    </Suspense>
  );
}

export function LazyLoginPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <LoginPage />
    </Suspense>
  );
}

export function LazyForgotPasswordPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <ForgotPasswordPage />
    </Suspense>
  );
}

export function LazyDashboardPage() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <DashboardPage />
    </Suspense>
  );
}
