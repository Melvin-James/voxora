export interface RouteFallbackProps {
  label?: string;
}

export function RouteFallback({ label = 'Loading view…' }: RouteFallbackProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-card border border-line bg-surface p-6 text-sm text-ink-muted"
    >
      {label}
    </div>
  );
}
