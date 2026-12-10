export default function Loading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-4 rounded-lg border border-border bg-card p-6"
    >
      <div className="h-5 w-48 animate-pulse rounded bg-muted" />
      <div className="h-4 w-full max-w-lg animate-pulse rounded bg-muted" />
      <span className="sr-only">Loading view...</span>
    </div>
  );
}
