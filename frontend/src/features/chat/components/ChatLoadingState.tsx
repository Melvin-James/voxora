export function ChatLoadingState() {
  return (
    <div aria-label="Loading chat messages" aria-busy="true" className="space-y-3 py-2">
      <div className="h-14 animate-pulse rounded-control bg-canvas" />
      <div className="h-14 animate-pulse rounded-control bg-canvas" />
      <div className="h-14 animate-pulse rounded-control bg-canvas" />
    </div>
  );
}
