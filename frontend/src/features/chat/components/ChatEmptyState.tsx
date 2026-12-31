export function ChatEmptyState() {
  return (
    <div className="flex flex-col items-center justify-center rounded-control border border-dashed border-line bg-canvas/50 px-4 py-10 text-center">
      <p className="text-sm font-medium text-ink">No messages yet</p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
        Start the discussion by sharing the first message with your room.
      </p>
    </div>
  );
}
