import { Link, NavLink } from 'react-router';
import { env } from '@/app/config/env';
import { cn } from '@/utils/cn';

const navLinkClassName = ({ isActive }: { isActive: boolean }) =>
  cn(
    'rounded-control px-3 py-1.5 text-sm font-medium transition-colors',
    isActive ? 'bg-brand/10 text-brand' : 'text-ink-muted hover:bg-canvas hover:text-ink',
  );

export function AppHeader() {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link to="/" className="flex items-center gap-2.5 text-ink">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-control bg-brand text-sm font-bold text-white"
          >
            V
          </span>
          <span className="text-base font-semibold tracking-tight">{env.appName}</span>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-2">
          <NavLink to="/" end className={navLinkClassName}>
            Home
          </NavLink>
          <NavLink to="/status" className={navLinkClassName}>
            System Status
          </NavLink>
        </nav>
      </div>
    </header>
  );
}
