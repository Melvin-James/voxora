import type { ChatTypingUser } from '@/types/api';

export interface ChatTypingIndicatorProps {
  typingUsers: ChatTypingUser[];
}

function formatTypingLabel(typingUsers: ChatTypingUser[]): string {
  if (typingUsers.length === 0) {
    return '';
  }
  if (typingUsers.length === 1) {
    return `${typingUsers[0]!.displayName} is typing…`;
  }
  if (typingUsers.length === 2) {
    return `${typingUsers[0]!.displayName} and ${typingUsers[1]!.displayName} are typing…`;
  }
  const extraCount = typingUsers.length - 2;
  const suffix = extraCount === 1 ? '1 other' : `${extraCount} others`;
  return `${typingUsers[0]!.displayName}, ${typingUsers[1]!.displayName}, and ${suffix} are typing…`;
}

export function ChatTypingIndicator({ typingUsers }: ChatTypingIndicatorProps) {
  const label = formatTypingLabel(typingUsers);

  return (
    <div role="status" aria-live="polite" className="min-h-[1.25rem] px-1 text-xs text-ink-muted">
      {label ? <span>{label}</span> : null}
    </div>
  );
}
