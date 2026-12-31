import type { ReactNode } from 'react';
import { Badge } from '@/components/atoms/Badge';

export interface AuthFormCardProps {
  badge?: string;
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthFormCard({ badge, title, description, children, footer }: AuthFormCardProps) {
  return (
    <div className="mx-auto w-full max-w-md">
      <section className="rounded-card border border-line bg-surface p-6 shadow-xs sm:p-8">
        {badge ? <Badge tone="brand">{badge}</Badge> : null}
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{description}</p>
        <div className="mt-6">{children}</div>
        {footer ? (
          <div className="mt-6 border-t border-line pt-4 text-sm text-ink-muted">{footer}</div>
        ) : null}
      </section>
    </div>
  );
}
