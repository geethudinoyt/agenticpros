import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

/** Top-level safety net: a render error shows a recoverable card instead of a blank page. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[command-center] render error", error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash-screen">
        <div className="card crash-card">
          <div className="brand-lockup">
            <div className="brand-mark brand-mark-lg" aria-hidden="true">
              <span />
            </div>
            <div className="brand-text">
              <strong>Command Center</strong>
              <span>Agent progress, verified</span>
            </div>
          </div>
          <h1>Something went wrong while drawing this page.</h1>
          <p>
            The engine and your data are untouched. Reload to continue; if it keeps happening, the
            message below and the browser console will show what broke.
          </p>
          <pre className="crash-detail">{this.state.error.message}</pre>
          <div className="handoff-actions">
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              Reload dashboard
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
