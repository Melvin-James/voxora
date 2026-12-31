import { useState } from 'react';
import { Badge } from '@/components/atoms/Badge';
import { Button } from '@/components/atoms/Button';
import type { ChatPresenceUser } from '@/types/api';

export interface ChatPresenceIndicatorProps {
  onlineCount: number;
  users: ChatPresenceUser[];
}

export function ChatPresenceIndicator({ onlineCount, users }: ChatPresenceIndicatorProps) {
  const [showList, setShowList] = useState(false);

  const namesSummary =
    users.length > 0
      ? `Online now: ${users.map((user) => user.displayName).join(', ')}`
      : 'No active chat participants yet';

  return (
    <div className="relative flex flex-col items-end gap-1.5">
      <div
        className="flex flex-wrap items-center gap-2"
        title={namesSummary}
        aria-label={namesSummary}
      >
        <Badge tone={onlineCount > 0 ? 'success' : 'neutral'}>
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${onlineCount > 0 ? 'bg-success' : 'bg-ink-muted'}`}
          />
          {onlineCount} online
        </Badge>

        {users.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={showList}
            aria-controls="chat-online-participants-list"
            className="h-auto px-2 py-0.5 text-[11px]"
            onClick={() => setShowList((open) => !open)}
          >
            {showList ? 'Hide' : 'Participants'}
          </Button>
        ) : null}
      </div>

      {showList && users.length > 0 ? (
        <ul
          id="chat-online-participants-list"
          aria-label="Online participants"
          className="flex flex-wrap justify-end gap-1.5"
        >
          {users.map((user) => (
            <li
              key={user.userId}
              className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink"
            >
              {user.displayName}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
