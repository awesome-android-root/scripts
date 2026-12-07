export function formatInteger(value: number): string {
  const negative = value < 0;
  const digits = String(Math.trunc(Math.abs(value)));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return negative ? `-${grouped}` : grouped;
}

export function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function utcMinute(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

export function percent(ratio: number, digits = 0): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function sanitize(message: string, token: string): string {
  if (token.length === 0) return message;
  return message.split(token).join("***");
}

export function clip(value: string, columns: number): string {
  if (columns <= 0) return "";
  const characters = [...value];
  return characters.length <= columns
    ? value
    : `${characters.slice(0, Math.max(0, columns - 1)).join("")}…`;
}
