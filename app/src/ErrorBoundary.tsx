import React, { ErrorInfo, ReactNode } from "react";

type State = { error: Error | null };

export class ErrorBoundary extends React.Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State { return { error }; }

  componentDidCatch(_error: Error, _info: ErrorInfo): void { /* rendered below for user diagnostics */ }

  render() {
    if (!this.state.error) return this.props.children;
    return <main style={{ maxWidth: 760, margin: "4rem auto", padding: "1.5rem", fontFamily: "sans-serif" }}>
      <h1>Awan could not start</h1>
      <p>{this.state.error.message}</p>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{this.state.error.stack}</pre>
      <button onClick={() => window.location.reload()}>Reload app</button>
    </main>;
  }
}
