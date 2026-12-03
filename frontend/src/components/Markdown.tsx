import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { memo, useDeferredValue } from "react";
import { Streamdown, type StreamdownTranslations } from "streamdown";

import { crashCheck } from "../lib/crash-switch";
import { t, type Locale } from "../lib/i18n";

const math = createMathPlugin({
  singleDollarTextMath: true,
  errorColor: "var(--danger)",
});

const plugins = { code, math, cjk, mermaid };

// Labels of streamdown's code, table, image, and Mermaid controls. The
// format names (CSV, PNG, …) keep streamdown's defaults.
const translationCache = new Map<Locale, Partial<StreamdownTranslations>>();
function translations(locale: Locale): Partial<StreamdownTranslations> {
  let value = translationCache.get(locale);
  if (!value) {
    value = {
      close: t("Close"),
      copied: t("Copied"),
      copyCode: t("Copy code"),
      copyLink: t("Copy link"),
      copyTable: t("Copy table"),
      copyTableAsCsv: t("Copy table as CSV"),
      copyTableAsMarkdown: t("Copy table as Markdown"),
      copyTableAsTsv: t("Copy table as TSV"),
      downloadDiagram: t("Download diagram"),
      downloadDiagramAsMmd: t("Download diagram as MMD"),
      downloadDiagramAsPng: t("Download diagram as PNG"),
      downloadDiagramAsSvg: t("Download diagram as SVG"),
      downloadFile: t("Download file"),
      downloadImage: t("Download image"),
      downloadTable: t("Download table"),
      downloadTableAsCsv: t("Download table as CSV"),
      downloadTableAsMarkdown: t("Download table as Markdown"),
      errorMermaid: t("Could not render the Mermaid chart"),
      exitFullscreen: t("Exit full screen"),
      externalLinkWarning: t("You're about to visit an external website."),
      imageNotAvailable: t("Image not available"),
      mermaidAriaLabel: t("Mermaid chart"),
      openExternalLink: t("Open external link?"),
      openLink: t("Open link"),
      resetView: t("Reset zoom and pan"),
      viewFullscreen: t("View full screen"),
      zoomIn: t("Zoom in"),
      zoomOut: t("Zoom out"),
    };
    translationCache.set(locale, value);
  }
  return value;
}

/**
 * `locale` is a prop, not a subscription: the memoized block renders again
 * when its row passes the new language.
 */
function MarkdownText({
  text,
  streaming,
  locale,
}: {
  text: string;
  streaming?: boolean;
  locale: Locale;
}) {
  crashCheck("markdown");
  const value = useDeferredValue(text);
  // Every option below must keep its identity across renders: Streamdown puts
  // them in its context and in each code block's highlight effect, so a new
  // array or object per update re-highlights every settled block (P-100).
  // Without shikiTheme, the code plugin supplies its github-light and
  // github-dark pair as one stable array.
  return (
    <Streamdown
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      className="streamdown-scope"
      plugins={plugins}
      codeBlockMaxHeight={420}
      parseIncompleteMarkdown
      translations={translations(locale)}
    >
      {value}
    </Streamdown>
  );
}

export const Markdown = memo(MarkdownText);
