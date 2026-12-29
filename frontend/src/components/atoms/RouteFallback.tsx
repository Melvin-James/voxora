export function RouteFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-card border border-line bg-surface p-6 text-sm text-ink-muted"
    >
      Loading view…
    </div>
  );
}
