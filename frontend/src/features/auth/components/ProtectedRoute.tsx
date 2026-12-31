import { Navigate, Outlet, useLocation } from 'react-router';
import { useAppSelector } from '@/app/store/hooks';
import { RouteFallback } from '@/components/atoms/RouteFallback';

export function ProtectedRoute() {
  const authStatus = useAppSelector((state) => state.auth.status);
  const user = useAppSelector((state) => state.auth.user);
  const location = useLocation();

  if (authStatus === 'initializing') {
    return <RouteFallback label="Restoring your session…" />;
  }

  if (authStatus === 'unauthenticated' || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
}
