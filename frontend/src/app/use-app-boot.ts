import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { api, insideShell } from "../lib/api";
import { crashCheck } from "../lib/crash-switch";
import { setLocale, t } from "../lib/i18n";
import { idleChoiceRevision, saveOptimisticChoice } from "../lib/optimistic-choice";
import {
  clampPanelWidth,
  DEFAULT_PANEL_WIDTHS,
  panelWidthsOf,
  type PanelWidths,
  type ResizablePanel,
} from "../lib/panel-widths";
import { setPlatform } from "../lib/platform";
import { settingsNotices } from "../lib/settings-notices";
import { toast } from "../lib/toast";
import {
  paletteOf,
  type Bootstrap,
  type Palette,
  type Settings,
  type Theme,
  type Workspace,
} from "../lib/types";

/** Applies the interface and code sizes. `load()` is the only writer, so the App root mounts already zoomed. */
function applyDisplaySettings(settings: Settings) {
  const root = document.documentElement;
  root.style.setProperty("--code-font-size", `${settings.codeFontSize}px`);
  root.style.setProperty("--ui-scale", String(settings.uiFontSize / 14));
}

// Once per page, not per mount: an error fallback's Try again remounts App and
// must not announce settings notices or review pi's configuration again.
const newSettingsNotices = settingsNotices();
let piConfigChecked = false;

/**
 * Starts the app: reads the bootstrap (again on `load()`), applies the
 * platform, sizes, and language before the first render with it, picks the
 * project to show, keeps pi's status current, and owns the theme, the palette,
 * and the panel widths with their optimistic saves.
 */
export function useAppBoot(setSelected: Dispatch<SetStateAction<Workspace | null>>) {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>("system");
  const [colorPalette, setColorPalette] = useState<Palette>("amber");
  // The last theme and palette known to be saved; a failed save restores them.
  const savedTheme = useRef<Theme>("system");
  const savedPalette = useRef<Palette>("amber");
  const [panelWidths, setPanelWidths] = useState<PanelWidths>(DEFAULT_PANEL_WIDTHS);
  // The widths on screen, read by a choice made before React renders again.
  const shownPanelWidths = useRef<PanelWidths>(DEFAULT_PANEL_WIDTHS);
  const savedPanelWidths = useRef<PanelWidths>(DEFAULT_PANEL_WIDTHS);
  const showPanelWidths = useCallback((next: PanelWidths) => {
    shownPanelWidths.current = next;
    setPanelWidths(next);
  }, []);

  const loadRevision = useRef(0);
  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    const themeRevision = idleChoiceRevision(savedTheme);
    const paletteRevision = idleChoiceRevision(savedPalette);
    const widthsRevision = idleChoiceRevision(savedPanelWidths);
    try {
      const next = await api.bootstrap();
      if (revision !== loadRevision.current) return;
      // Before the first render with this boot, so shortcuts and the App root
      // measurement already see the platform and the interface size, and the
      // first frame is in the language the app shows.
      setPlatform(next.platform);
      applyDisplaySettings(next.settings);
      setLocale(next.language);
      setBoot(next);
      if (themeRevision !== undefined && themeRevision === idleChoiceRevision(savedTheme)) {
        savedTheme.current = next.settings.theme;
        setTheme(savedTheme.current);
      }
      if (paletteRevision !== undefined && paletteRevision === idleChoiceRevision(savedPalette)) {
        savedPalette.current = paletteOf(next.settings.palette);
        setColorPalette(savedPalette.current);
      }
      if (widthsRevision !== undefined && widthsRevision === idleChoiceRevision(savedPanelWidths)) {
        const widths = panelWidthsOf(next.settings);
        savedPanelWidths.current = widths;
        const shown = shownPanelWidths.current;
        if (shown.sidebar !== widths.sidebar || shown.right !== widths.right) {
          showPanelWidths(widths);
        }
      }
      setSelected((current) => {
        if (current) {
          return next.recents.find((r) => r.path === current.path) ?? current;
        }
        return (
          next.recents.find((r) => r.path === next.settings.lastWorkspace) ??
          next.recents[0] ??
          null
        );
      });
      setFatal(null);
    } catch (err) {
      if (revision === loadRevision.current) {
        setFatal(err instanceof Error ? err.message : String(err));
      }
    }
  }, [setSelected, showPanelWidths]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => api.onPiStatus((pi) => setBoot((b) => (b ? { ...b, pi } : b))), []);

  // The preview's crash probe. load() applies the language before setBoot, so
  // the fallback is in the language the app shows.
  useEffect(() => {
    if (boot) crashCheck("root");
  });

  // load() applies the language before setBoot, so the notice is in it.
  useEffect(() => {
    if (!boot) return;
    for (const notice of newSettingsNotices(boot)) {
      if (notice.kind === "damaged") {
        toast.warning(t("Settings file was damaged"), {
          description: t("brandy kept the damaged file as {path}.", { path: notice.backup }),
          timeout: 0,
        });
      } else {
        toast.warning(t("Settings could not be read"), {
          description: t(
            "brandy will not change {path} until it can read it. Fix the file's permissions; the next save reloads it.",
            { path: notice.path },
          ),
          timeout: 0,
        });
      }
    }
  }, [boot]);

  useEffect(() => {
    if (!boot) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme =
        theme === "light" ? "light" : theme === "dark" ? "dark" : "light dark";
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme, boot]);

  useEffect(() => {
    if (!boot) return;
    document.documentElement.dataset.palette = colorPalette;
  }, [colorPalette, boot]);

  const chooseTheme = useCallback(
    (next: Theme) =>
      saveOptimisticChoice({
        committed: savedTheme,
        next,
        apply: setTheme,
        save: () => api.setTheme(next),
      }),
    [],
  );

  const choosePalette = useCallback(
    (next: Palette) =>
      saveOptimisticChoice({
        committed: savedPalette,
        next,
        apply: setColorPalette,
        save: () => api.setPreferences({ palette: next }),
      }),
    [],
  );

  // Saves one panel's width; the other keeps what is on screen.
  const choosePanelWidth = useCallback(
    (panel: ResizablePanel, width: number) => {
      const value = clampPanelWidth(panel, width);
      if (shownPanelWidths.current[panel] === value) return Promise.resolve();
      const next = { ...shownPanelWidths.current, [panel]: value };
      return saveOptimisticChoice({
        committed: savedPanelWidths,
        next,
        apply: (update) => showPanelWidths(update(shownPanelWidths.current)),
        save: () =>
          api.setPreferences(panel === "sidebar" ? { sidebarWidth: value } : { rightWidth: value }),
      });
    },
    [showPanelWidths],
  );

  return {
    boot,
    fatal,
    load,
    theme,
    colorPalette,
    chooseTheme,
    choosePalette,
    panelWidths,
    choosePanelWidth,
  };
}

/**
 * Reviews pi's configuration once per app session when it changed since the
 * last confirmation. This reads only; the dialog writes after a user action.
 * `open` must be stable.
 */
export function usePiConfigReview(
  boot: Bootstrap | null,
  workspace: string | undefined,
  open: () => void,
) {
  useEffect(() => {
    if (!boot || !insideShell || boot.pi.checking || !boot.pi.compatible) return;
    if (piConfigChecked) return;
    piConfigChecked = true;
    void api
      .piConfigInspect(workspace ?? "")
      .then((snap) => {
        // An empty configuration has nothing to review; do not interrupt.
        const empty =
          !snap.defaults.provider &&
          !snap.defaults.model &&
          !snap.defaults.thinking &&
          snap.providers.length === 0 &&
          snap.skills.length === 0 &&
          snap.extensions.length === 0 &&
          snap.packages.length === 0 &&
          snap.userMcp.length === 0;
        if (!empty && snap.fingerprint !== (boot.settings.piConfigHash ?? "")) open();
      })
      .catch(() => {});
  }, [boot, workspace, open]);
}

/**
 * Opens web links in the browser. Relative, data:, javascript: and other
 * scheme links must not replace the app page; downloads and in-page fragments
 * are allowed.
 */
export function useExternalLinks() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      if (/^(https?:|mailto:)/i.test(href)) {
        event.preventDefault();
        void api.openExternal(href);
      } else if (!anchor.hasAttribute("download") && !href.startsWith("#")) {
        event.preventDefault();
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
}
