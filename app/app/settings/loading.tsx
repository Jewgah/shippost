// Shown at once while /settings renders, so the click never looks ignored.
export default function Loading() {
  return (
    <div className="mx-auto max-w-4xl animate-pulse space-y-4" aria-busy="true" aria-label="Loading settings">
      <div className="h-4 w-16 rounded bg-elevated" />
      <div className="h-7 w-40 rounded bg-elevated" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-36 rounded-2xl border border-border bg-surface" />
      ))}
    </div>
  );
}
