import { Link, NavLink, useNavigate } from 'react-router';
import { env } from '@/app/config/env';
import { useAppSelector } from '@/app/store/hooks';
import { Button } from '@/components/atoms/Button';
import { useLogoutMutation } from '@/features/auth/authApi';
import { notifyInfo, TOAST_IDS } from '@/lib/toast';
import { cn } from '@/utils/cn';

const navLinkClassName = ({ isActive }: { isActive: boolean }) =>
  cn(
    'rounded-control px-3 py-1.5 text-sm font-medium transition-colors',
    isActive ? 'bg-brand/10 text-brand' : 'text-ink-muted hover:bg-canvas hover:text-ink',
  );

export function AppHeader() {
  const navigate = useNavigate();
  const authStatus = useAppSelector((state) => state.auth.status);
  const user = useAppSelector((state) => state.auth.user);
  const [logoutMutation, { isLoading: isLoggingOut }] = useLogoutMutation();

  const isAuthenticated =
    (authStatus === 'authenticated' || authStatus === 'refreshing') && Boolean(user);

  const handleHeaderLogout = async () => {
    try {
      await logoutMutation().unwrap();
      notifyInfo('You have been signed out.', { id: TOAST_IDS.AUTH_ACTION });
    } catch {
      notifyInfo('Signed out locally.', { id: TOAST_IDS.AUTH_ACTION });
    }
    void navigate('/login', { replace: true });
  };

  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link to="/" className="flex items-center gap-2.5 text-ink">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-control bg-brand text-sm font-bold text-white"
          >
            V
          </span>
          <span className="text-base font-semibold tracking-tight">{env.appName}</span>
        </Link>

        <nav
          aria-label="Primary navigation"
          className="flex flex-wrap items-center gap-1.5 sm:gap-2"
        >
          <NavLink to="/" end className={navLinkClassName}>
            Home
          </NavLink>
          <NavLink to="/status" className={navLinkClassName}>
            System Status
          </NavLink>

          {isAuthenticated ? (
            <>
              <NavLink to="/dashboard" className={navLinkClassName}>
                Dashboard
              </NavLink>
              <NavLink to="/rooms" className={navLinkClassName}>
                My Rooms
              </NavLink>
              <Button
                variant="outline"
                size="sm"
                disabled={isLoggingOut}
                onClick={() => void handleHeaderLogout()}
              >
                {isLoggingOut ? 'Signing out…' : 'Sign out'}
              </Button>
            </>
          ) : authStatus !== 'initializing' ? (
            <>
              <NavLink to="/login" className={navLinkClassName}>
                Sign in
              </NavLink>
              <Button asChild variant="primary" size="sm">
                <Link to="/register">Get started</Link>
              </Button>
            </>
          ) : null}
        </nav>
      </div>
    </header>
  );
}
