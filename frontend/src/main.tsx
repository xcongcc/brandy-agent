import { renderRoot } from "./app/root";
import { insideShell } from "./lib/api";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

// The crash probe exists only in the development preview; the guard keeps it
// out of production builds (`scripts/check.sh` checks the build for it).
const probe =
  import.meta.env.DEV && !insideShell
    ? import("./lib/crash-probe").then((m) => m.startCrashProbe(window.location.search))
    : Promise.resolve();

void probe.then(() => renderRoot(root));
