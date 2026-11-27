import "./polyfills";
import React from "react";
import ReactDOM from "react-dom/client";
import { SolanaProvider } from "./SolanaProvider";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <SolanaProvider>
        <App />
      </SolanaProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
