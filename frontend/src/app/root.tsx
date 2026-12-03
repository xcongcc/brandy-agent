import { StrictMode, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { ErrorBoundary, PanelErrorFallback, rootErrorOptions } from "../components/ErrorBoundary";
import { TooltipProvider } from "../components/ui/tooltip";
import { getLocale, initShellLocale, subscribeLocale } from "../lib/i18n";
import { Toaster } from "../lib/toast";
import { recordUiError } from "../lib/ui-errors";
import { startAgentEvents } from "../store/chat";
import { App } from "./App";

function LocaleRoot() {
  useSyncExternalStore(subscribeLocale, getLocale);
  return <App />;
}

/**
 * The root boundary sits outside every provider so its fallback renders even
 * when a provider fails. Try again remounts App; chat state lives in the store.
 */
export function RootTree() {
  return (
    <ErrorBoundary
      region="root"
      fallback={({ reset }) => (
        <LocaleFallback>
          <PanelErrorFallback kind="restart" reset={reset} className="bg-canvas text-fg" />
          <ErrorBoundary region="toaster" fallback={() => null}>
            <Toaster />
          </ErrorBoundary>
        </LocaleFallback>
      )}
    >
      <TooltipProvider>
        <LocaleRoot />
      </TooltipProvider>
    </ErrorBoundary>
  );
}

function LocaleFallback({ children }: { children: ReactNode }) {
  useSyncExternalStore(subscribeLocale, getLocale);
  return <>{children}</>;
}

let globalHandlers = false;

/**
 * The browser reports these when ResizeObserver notifications move to the next
 * frame. They carry no exception and do not mean anything failed.
 */
const benignResizeObserverMessages = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);

/** Records errors that no boundary sees: event handlers and promises. */
export function installGlobalErrorHandlers() {
  if (globalHandlers) return;
  globalHandlers = true;
  window.addEventListener("error", (event) => {
    if (event.error == null && benignResizeObserverMessages.has(event.message)) return;
    recordUiError("window", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => recordUiError("promise", event.reason));
}

export function renderRoot(container: HTMLElement) {
  // Before the first render, and outside React, so pi events keep reaching the
  // store while an error fallback replaces the App.
  startAgentEvents();
  installGlobalErrorHandlers();
  // The splash and every later render start in the shell's language.
  initShellLocale();
  const root = createRoot(container, rootErrorOptions);
  root.render(
    <StrictMode>
      <RootTree />
    </StrictMode>,
  );
  return root;
}
