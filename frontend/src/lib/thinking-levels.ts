import { t, type MessageKey } from "./i18n";

const labels: Record<string, MessageKey> = {
  off: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/** The label for a pi thinking level; a level brandy does not know is shown as is. */
export function thinkingLevelLabel(level: string): string {
  const key = labels[level];
  return key ? t(key) : level;
}
