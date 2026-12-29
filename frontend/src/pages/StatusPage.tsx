import { Link } from 'react-router';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { useSocketStatus } from '@/hooks/useSocketStatus';
import { useGetHealthStatusQuery } from '@/services/api/baseApi';

export function StatusPage() {
  const socketStatus = useSocketStatus();
  const { data, isLoading, isError, refetch } = useGetHealthStatusQuery();

  const apiBadge = isLoading ? (
    <Badge tone="warning">Checking API…</Badge>
  ) : isError ? (
    <Badge tone="danger">API Unreachable</Badge>
  ) : (
    <Badge tone="success">API Healthy</Badge>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">System Status</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Inspects the scaffolded RTK Query API and Socket.IO client boundaries.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/">Back to Home</Link>
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">Backend HTTP Boundary</h2>
            {apiBadge}
          </div>
          <div className="mt-3 text-sm text-ink-muted">
            {isLoading && <p>Querying backend health endpoint…</p>}
            {isError && (
              <p>
                Unable to reach the backend `/api/v1/health` endpoint. Start the backend server to
                verify live connectivity.
              </p>
            )}
            {data && (
              <dl className="space-y-1 text-xs">
                <div className="flex justify-between">
                  <dt className="font-medium text-ink">Service</dt>
                  <dd>{data.data.service}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="font-medium text-ink">Environment</dt>
                  <dd>{data.data.environment}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="font-medium text-ink">Status</dt>
                  <dd>{data.data.status}</dd>
                </div>
              </dl>
            )}
          </div>
          <div className="mt-4">
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Refresh Health Check
            </Button>
          </div>
        </section>

        <section className="rounded-card border border-line bg-surface p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">Real-Time Socket Boundary</h2>
            <Badge tone="neutral">{socketStatus}</Badge>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-ink-muted">
            The Socket.IO client stays disconnected until authenticated real-time room features are
            implemented and connected deliberately.
          </p>
        </section>
      </div>
    </div>
  );
}
