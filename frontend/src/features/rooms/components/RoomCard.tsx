import { Link } from 'react-router';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import { copyToClipboard } from '@/features/rooms/utils/clipboard';
import type { RoomSummary } from '@/types/api';

export interface RoomCardProps {
  room: RoomSummary;
}

export function RoomCard({ room }: RoomCardProps) {
  const memberLabel = room.memberCount === 1 ? '1 member' : `${room.memberCount} members`;

  return (
    <article className="flex flex-col justify-between rounded-card border border-line bg-surface p-5 shadow-xs transition-colors hover:border-brand/30">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge tone={room.role === 'owner' ? 'brand' : 'neutral'}>
            {room.role === 'owner' ? 'Owner' : 'Member'}
          </Badge>
          <span className="text-xs text-ink-muted">{memberLabel}</span>
        </div>

        <h3 className="mt-3 text-base font-semibold text-ink">{room.name}</h3>

        {room.description ? (
          <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-ink-muted">
            {room.description}
          </p>
        ) : (
          <p className="mt-1.5 text-sm italic text-ink-muted/75">No description provided</p>
        )}

        <dl className="mt-4 space-y-1.5 border-t border-line pt-3 text-xs">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-muted">Owner</dt>
            <dd className="font-medium text-ink">{room.owner.displayName}</dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-ink-muted">Room code</dt>
            <dd className="font-mono font-semibold text-ink">{room.code}</dd>
          </div>
        </dl>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Copy room code ${room.code}`}
          onClick={() => void copyToClipboard(room.code, `Copied room code ${room.code}`)}
        >
          Copy code
        </Button>
        <Button asChild variant="primary" size="sm">
          <Link to={`/rooms/${room.id}`}>Open room</Link>
        </Button>
      </div>
    </article>
  );
}
