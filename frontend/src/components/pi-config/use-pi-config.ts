import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../../lib/api";
import type { SaveRun } from "../../lib/use-save-action";
import type { AvailableModel, Snapshot } from "../../mygo";

/** What a section needs to write pi's files: the panel's shared save state and the reload after a write. */
export type PiConfigActions = {
  busy: boolean;
  run: SaveRun;
  reloadAndConfirm: () => Promise<unknown>;
};

let modelsCache: { at: number; models: AvailableModel[] } | null = null;
const MODELS_TTL = 60_000;

/**
 * pi's configuration as brandy inspected it and pi's model list. `onLoaded`
 * runs after each load (on mount and on Refresh), not after the reload that
 * follows a save, so a save keeps the drafts the user is editing.
 */
export function usePiConfig({
  workspace,
  onConfirmed,
  onLoaded,
}: {
  workspace?: string;
  onConfirmed: (hash: string) => void;
  onLoaded: (snapshot: Snapshot) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.piConfigInspect(workspace ?? "");
      setSnapshot(next);
      loaded.current(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  const loadModels = useCallback(async (force = false) => {
    if (!force && modelsCache && Date.now() - modelsCache.at < MODELS_TTL) {
      setModels(modelsCache.models);
      return;
    }
    setModelsLoading(true);
    try {
      const list = await api.piConfigModels();
      modelsCache = { at: Date.now(), models: list };
      setModels(list);
    } catch {
      setModels([]);
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadModels();
  }, [load, loadModels]);

  const refresh = useCallback(() => {
    modelsCache = null;
    void load();
    void loadModels(true);
  }, [load, loadModels]);

  // A save records the new fingerprint, so editing does not prompt again.
  const reloadAndConfirm = useCallback(async () => {
    const next = await api.piConfigInspect(workspace ?? "");
    setSnapshot(next);
    modelsCache = null;
    void loadModels(true);
    await api.setPreferences({ piConfigHash: next.fingerprint });
    onConfirmed(next.fingerprint);
    return next;
  }, [workspace, onConfirmed]);

  return { snapshot, models, modelsLoading, loading, error, refresh, reloadAndConfirm };
}
