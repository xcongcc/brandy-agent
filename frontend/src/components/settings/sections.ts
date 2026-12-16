import { t, type MessageKey } from "../../lib/i18n";

export type SettingsSection = {
  id: string;
  group: "general" | "pi";
  label: MessageKey;
  /** Copy on the page; search matches it in English and in the app language. */
  keywords: MessageKey[];
  /** Search terms that are not copy, such as file names; matched as written. */
  aliases?: string[];
};

export const SECTIONS: SettingsSection[] = [
  {
    id: "appearance",
    group: "general",
    label: "Appearance",
    keywords: [
      "System",
      "Light",
      "Dark",
      "Palette",
      "Amber",
      "Graphite",
      "Teal",
      "Ink",
      "Language",
      "Show raw extension widgets",
    ],
    aliases: ["Theme"],
  },
  {
    id: "notifications",
    group: "general",
    label: "Notifications",
    keywords: ["Desktop notifications", "Test notification"],
    aliases: ["background run"],
  },
  {
    id: "sessions",
    group: "general",
    label: "Sessions",
    keywords: ["Generate session titles", "Compact the context at", "Auto-compact"],
    aliases: ["title", "name", "provider", "compaction", "context", "threshold"],
  },
  {
    id: "voice",
    group: "general",
    label: "Voice",
    keywords: [
      "Speech service",
      "Speech model",
      "Voice ID",
      "Speed",
      "Preview voice",
      "Key variable",
      "Base URL",
    ],
    aliases: ["TTS", "read aloud", "text to speech", "audio"],
  },
  {
    id: "text",
    group: "general",
    label: "Text and input",
    keywords: ["Code font size", "Interface size", "Send on Enter"],
  },
  {
    id: "executable",
    group: "general",
    label: "pi executable",
    keywords: ["Use path", "Check", "Auto-detect pi"],
    aliases: ["pi path", "version"],
  },
  {
    id: "approvals",
    group: "general",
    label: "Approvals",
    keywords: [
      "Default for new sessions",
      "Default",
      "Full access",
      "Use brandy approvals",
      "Always allowed commands",
    ],
    aliases: ["permissions"],
  },
  {
    id: "updates",
    group: "general",
    label: "Updates",
    keywords: ["Check for updates…"],
    aliases: ["GitHub Releases"],
  },
  {
    id: "diagnostics",
    group: "general",
    label: "Diagnostics",
    keywords: [
      "Copy report",
      "Reveal data folder",
      "Runtime diagnostics",
      "Generate preview",
      "Copy runtime diagnostics",
    ],
    aliases: ["paths"],
  },
  {
    id: "defaults",
    group: "pi",
    label: "Defaults",
    keywords: ["Default provider", "Default model", "Thinking level", "Automatic", "Save defaults"],
  },
  {
    id: "models",
    group: "pi",
    label: "Models and providers",
    keywords: ["API key", "Base URL", "Add provider", "Sign in"],
    aliases: ["login", "credentials", "models.json"],
  },
  {
    id: "skills",
    group: "pi",
    label: "Skills",
    keywords: ["Add skill path"],
    aliases: ["settings.json"],
  },
  {
    id: "extensions",
    group: "pi",
    label: "Extensions",
    keywords: ["Add package", "Add extension path", "Pi packages"],
  },
  { id: "mcp", group: "pi", label: "MCP servers", keywords: [], aliases: ["mcp.json"] },
];

/** The sections that match a search, in table order; all of them for an empty search. */
export function filterSections(query: string): SettingsSection[] {
  const term = query.trim().toLowerCase();
  if (!term) return SECTIONS;
  return SECTIONS.filter(
    (entry) =>
      [entry.label, ...entry.keywords].some((text) =>
        `${text} ${t(text)}`.toLowerCase().includes(term),
      ) || entry.aliases?.some((text) => text.toLowerCase().includes(term)),
  );
}
