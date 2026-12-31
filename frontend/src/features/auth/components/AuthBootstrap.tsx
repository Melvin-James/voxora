import { useEffect } from 'react';
import { useAppSelector } from '@/app/store/hooks';
import { useRestoreSessionMutation } from '@/features/auth/authApi';
import { useAuthenticatedSocket } from '@/hooks/useAuthenticatedSocket';

export function AuthBootstrap() {
  const authStatus = useAppSelector((state) => state.auth.status);
  const [restoreSession] = useRestoreSessionMutation();

  useAuthenticatedSocket();

  useEffect(() => {
    if (authStatus !== 'initializing') {
      return;
    }

    void restoreSession();
  }, [authStatus, restoreSession]);

  return null;
}
