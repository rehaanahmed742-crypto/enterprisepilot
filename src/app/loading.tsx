export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <div className="space-y-2">
        <div className="h-7 w-56 rounded-md bg-raised" />
        <div className="h-4 w-96 max-w-full rounded-md bg-raised" />
      </div>
      <div className="grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-2 bg-surface p-5">
            <div className="h-3.5 w-24 rounded bg-raised" />
            <div className="h-7 w-28 rounded bg-raised" />
          </div>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-56 rounded-xl border border-border bg-surface p-5" />
        <div className="h-56 rounded-xl border border-border bg-surface p-5" />
      </div>
      <span className="sr-only">Loading view...</span>
    </div>
  );
}
