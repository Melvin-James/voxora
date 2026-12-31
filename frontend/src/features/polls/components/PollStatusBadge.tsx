import { Badge, type BadgeTone } from '@/components/atoms/Badge';
import type { PollStatus } from '@/types/api';

const STATUS_META: Record<PollStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Draft', tone: 'warning' },
  active: { label: 'Active', tone: 'success' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export interface PollStatusBadgeProps {
  status: PollStatus;
  className?: string;
}

export function PollStatusBadge({ status, className }: PollStatusBadgeProps) {
  const meta = STATUS_META[status];
  return (
    <Badge tone={meta.tone} className={className}>
      {meta.label}
    </Badge>
  );
}
