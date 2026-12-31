import { Navigate, Outlet, useLocation } from 'react-router';
import { useAppSelector } from '@/app/store/hooks';
import { RouteFallback } from '@/components/atoms/RouteFallback';

interface LocationState {
  from?: { pathname?: string; search?: string };
}

export function GuestOnlyRoute() {
  const authStatus = useAppSelector((state) => state.auth.status);
  const user = useAppSelector((state) => state.auth.user);
  const location = useLocation();

  if (authStatus === 'initializing') {
    return <RouteFallback label="Checking authentication status…" />;
  }

  if ((authStatus === 'authenticated' || authStatus === 'refreshing') && user) {
    const state = location.state as LocationState | null;
    const destination =
      state?.from?.pathname &&
      !['/login', '/register', '/verify-email', '/forgot-password'].includes(state.from.pathname)
        ? `${state.from.pathname}${state.from.search ?? ''}`
        : '/dashboard';
    return <Navigate to={destination} replace />;
  }

  return <Outlet />;
}
