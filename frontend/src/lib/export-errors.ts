import { t, type MessageKey } from "./i18n";

/**
 * The export errors Go returns from Manager.exportHtml (internal/agent),
 * matched exactly and shown in the interface language. Any other error text
 * is shown as is.
 */
const EXPORT_ERRORS: [string, MessageKey][] = [
  [
    "pi did not report where it wrote the export; update pi and try again",
    "pi did not report where it wrote the export; update pi and try again.",
  ],
];

export function localizeExportError(text: string): string {
  for (const [goText, key] of EXPORT_ERRORS) {
    if (text === goText) return t(key);
  }
  return text;
}
