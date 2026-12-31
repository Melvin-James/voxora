import type { Poll } from '@/types/api';
import { PollCard } from './PollCard';

export interface PollListProps {
  roomId: string;
  polls: ReadonlyArray<Poll>;
  isOwner: boolean;
  onEditDraft: (poll: Poll) => void;
}

export function PollList({ roomId, polls, isOwner, onEditDraft }: PollListProps) {
  return (
    <div className="space-y-4">
      {polls.map((poll) => (
        <PollCard
          key={poll.id}
          roomId={roomId}
          poll={poll}
          isOwner={isOwner}
          onEditDraft={onEditDraft}
        />
      ))}
    </div>
  );
}
