import { Link } from 'react-router';
import { useAppSelector } from '@/app/store/hooks';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { ArchitectureDialog } from '@/components/molecules/ArchitectureDialog';

const plannedPillars = [
  {
    title: 'Interactive Polling',
    description:
      'Room-scoped polls with server-enforced single-vote integrity and live aggregate result updates.',
  },
  {
    title: 'Real-Time Room Chat',
    description:
      'Low-latency room discussion with cursor-paginated history, message ownership controls, and typing cues.',
  },
  {
    title: 'Durable Foundation',
    description:
      'TypeScript strict mode, validated API boundaries, Redis-backed coordination, and MongoDB persistence.',
  },
] as const;

export function LandingPage() {
  const authStatus = useAppSelector((state) => state.auth.status);
  const user = useAppSelector((state) => state.auth.user);
  const isAuthenticated =
    (authStatus === 'authenticated' || authStatus === 'refreshing') && Boolean(user);

  return (
    <div className="space-y-10">
      <section className="rounded-card border border-line bg-surface p-6 shadow-xs sm:p-10">
        <Badge tone="brand">Every Voice Matters.</Badge>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
          Voxora — Real-Time Polling &amp; Room Discussion
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-ink-muted">
          Voxora brings live audience polling and room-based conversation together in a single,
          responsive workspace. Create an account, verify your email, and sign in to access your
          authenticated workspace.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {isAuthenticated ? (
            <Button asChild variant="primary">
              <Link to="/dashboard">Open Dashboard</Link>
            </Button>
          ) : (
            <>
              <Button asChild variant="primary">
                <Link to="/register">Create Account</Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/login">Sign In</Link>
              </Button>
            </>
          )}
          <Button asChild variant="outline">
            <Link to="/status">Check System Status</Link>
          </Button>
          <ArchitectureDialog />
        </div>
      </section>

      <section aria-labelledby="pillars-heading" className="space-y-4">
        <h2 id="pillars-heading" className="text-lg font-semibold text-ink">
          Core Planned Capabilities
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {plannedPillars.map((pillar) => (
            <article
              key={pillar.title}
              className="rounded-card border border-line bg-surface p-5 shadow-xs"
            >
              <h3 className="text-base font-semibold text-ink">{pillar.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-muted">{pillar.description}</p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
