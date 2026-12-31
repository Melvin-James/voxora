import { Button } from '@/components/atoms/Button';

export interface ChatMessageActionsProps {
  disabled?: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

export function ChatMessageActions({ disabled, onEdit, onDelete }: ChatMessageActionsProps) {
  return (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        className="h-auto border-transparent bg-transparent px-2 py-0.5 text-xs text-ink-muted hover:bg-surface hover:text-ink"
        onClick={onEdit}
      >
        Edit
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        className="h-auto border-transparent bg-transparent px-2 py-0.5 text-xs text-danger hover:bg-danger/10"
        onClick={onDelete}
      >
        Delete
      </Button>
    </div>
  );
}
