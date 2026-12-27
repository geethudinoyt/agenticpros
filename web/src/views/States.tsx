import { IconAlert, IconArrowRight, IconFolder, IconRefresh } from "../icons";

export function LoadingBlock({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  return (
    <div className="loading-block">
      {error ? (
        <>
          <IconAlert size={18} />
          <span>{error}</span>
          {onRetry && (
            <button className="btn btn-ghost btn-sm" onClick={onRetry}>
              <IconRefresh size={13} /> Retry
            </button>
          )}
        </>
      ) : (
        <>
          <span className="spinner" />
          <span>Loading workspace…</span>
        </>
      )}
    </div>
  );
}

export function NotFound({ onOverview }: { onOverview: () => void }) {
  return (
    <section className="card card-pad notfound">
      <IconFolder size={22} />
      <h2>Project not found</h2>
      <p>It may have been created in another workspace, or the link is out of date.</p>
      <button className="btn btn-ghost" onClick={onOverview}>
        <IconArrowRight size={13} /> Back to overview
      </button>
    </section>
  );
}
