import { renderRoot } from "./app/root";
import { insideShell } from "./lib/api";
import { setLocale } from "./lib/i18n";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

// The crash probe and the mock exist only in the development preview; the
// guard keeps them out of production builds (`scripts/check.sh` checks the
// build for the probe). The preview starts in the mock's language, as the
// shell's page starts in the shell's.
const probe =
  import.meta.env.DEV && !insideShell
    ? Promise.all([
        import("./lib/crash-probe").then((m) => m.startCrashProbe(window.location.search)),
        import("./lib/mock").then((m) => setLocale(m.mockLanguage())),
      ])
    : Promise.resolve();

void probe.then(() => renderRoot(root));
