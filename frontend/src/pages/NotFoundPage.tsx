import { Link } from 'react-router';
import { Button } from '@/components/atoms/Button';

export function NotFoundPage() {
  return (
    <section className="rounded-card border border-line bg-surface p-8 text-center shadow-xs">
      <p className="text-sm font-semibold text-brand">404</p>
      <h1 className="mt-2 text-2xl font-semibold text-ink">Page not found</h1>
      <p className="mt-2 text-sm text-ink-muted">
        The requested route does not exist in the current Voxora scaffold.
      </p>
      <div className="mt-6 flex justify-center">
        <Button asChild variant="primary">
          <Link to="/">Return Home</Link>
        </Button>
      </div>
    </section>
  );
}
