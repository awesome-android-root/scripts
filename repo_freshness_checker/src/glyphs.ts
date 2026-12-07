export const GLYPHS = {
  dashboard: "📊",
  token: "🔑",
  input: "📂",
  output: "📝",
  results: "📋",
  logs: "🧾",
  settings: "⚙️",
  start: "▶️",
  stop: "⏹️",
  archived: "📦",
  unknown: "❓",
  unreachable: "⚠️",
} as const;

export type Glyph = keyof typeof GLYPHS;
