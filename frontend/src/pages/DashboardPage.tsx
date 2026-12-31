import { Link, useNavigate } from 'react-router';
import { useAppSelector } from '@/app/store/hooks';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { useLogoutAllMutation, useLogoutMutation } from '@/features/auth/authApi';
import { parseApiError } from '@/features/auth/utils/apiError';
import { useSocketStatus } from '@/hooks/useSocketStatus';
import { notifyError, notifyInfo, notifySuccess, TOAST_IDS } from '@/lib/toast';

export function DashboardPage() {
  const navigate = useNavigate();
  const user = useAppSelector((state) => state.auth.user);
  const socketStatus = useSocketStatus();
  const [logoutMutation, { isLoading: isLoggingOut }] = useLogoutMutation();
  const [logoutAllMutation, { isLoading: isLoggingOutAll }] = useLogoutAllMutation();

  const socketTone =
    socketStatus === 'connected'
      ? 'success'
      : socketStatus === 'connecting'
        ? 'warning'
        : socketStatus === 'error'
          ? 'danger'
          : 'neutral';

  const handleLogout = async () => {
    try {
      await logoutMutation().unwrap();
      notifyInfo('You have been signed out.', { id: TOAST_IDS.AUTH_ACTION });
    } catch {
      notifyInfo('Signed out locally.', { id: TOAST_IDS.AUTH_ACTION });
    }
    void navigate('/login', { replace: true });
  };

  const handleLogoutAll = async () => {
    try {
      await logoutAllMutation().unwrap();
      notifySuccess('Signed out of all active sessions.', { id: TOAST_IDS.AUTH_ACTION });
      void navigate('/login', { replace: true });
    } catch (error) {
      const parsed = parseApiError(error, 'Unable to revoke all sessions. Please try again.');
      notifyError(parsed.message, { id: TOAST_IDS.AUTH_ERROR });
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-card border border-line bg-surface p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Badge tone="success">Verified account</Badge>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
              Welcome, {user?.displayName ?? 'Member'}
            </h1>
            <p className="mt-1.5 text-sm text-ink-muted">
              Your authenticated Voxora workspace is ready. Rooms, live polls, and room chat will
              appear here next.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="outline"
              size="sm"
              disabled={isLoggingOut || isLoggingOutAll}
              onClick={() => void handleLogout()}
            >
              {isLoggingOut ? 'Signing out…' : 'Sign out'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={isLoggingOut || isLoggingOutAll}
              onClick={() => void handleLogoutAll()}
            >
              {isLoggingOutAll ? 'Revoking…' : 'Sign out all sessions'}
            </Button>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-5 shadow-xs">
          <h2 className="text-base font-semibold text-ink">Account Identity</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-ink-muted">Display name</dt>
              <dd className="font-medium text-ink">{user?.displayName}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-muted">Email</dt>
              <dd className="font-medium text-ink">{user?.email}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-muted">Verification</dt>
              <dd>
                <Badge tone="success">Verified</Badge>
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-card border border-line bg-surface p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">Real-Time Socket Session</h2>
            <Badge tone={socketTone}>{socketStatus}</Badge>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-ink-muted">
            Authenticated Socket.IO transport connects automatically with your in-memory bearer
            token and disconnects cleanly upon logout or session expiry.
          </p>
        </section>
      </div>

      <section className="rounded-card border border-line bg-surface p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Room Spaces</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Create persistent rooms with unique joining codes or join spaces shared by your team.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" size="sm">
              <Link to="/rooms/join">Join with code</Link>
            </Button>
            <Button asChild variant="primary" size="sm">
              <Link to="/rooms">Open My Rooms</Link>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
