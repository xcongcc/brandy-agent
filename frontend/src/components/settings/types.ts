import type { api } from "../../lib/api";

/** Saves preference fields through the dialog's shared save feedback. */
export type SavePreferences = (
  preferences: Parameters<typeof api.setPreferences>[0],
) => Promise<void>;
