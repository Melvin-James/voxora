import type { ReactNode } from 'react';
import { Badge, type BadgeTone } from '@/components/atoms/Badge';

export interface PageHeaderProps {
  badge?: string;
  badgeTone?: BadgeTone;
  title: string;
  description?: string;
  actions?: ReactNode;
}

export function PageHeader({
  badge,
  badgeTone = 'brand',
  title,
  description,
  actions,
}: PageHeaderProps) {
  return (
    <section className="rounded-card border border-line bg-surface p-6 shadow-xs sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          {badge ? <Badge tone={badgeTone}>{badge}</Badge> : null}
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
      </div>
    </section>
  );
}
