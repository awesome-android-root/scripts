/** Human-readable text for a thrown value. */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "number" || typeof error === "boolean")
    return `${error}`;
  const value: unknown = error;
  try {
    return (value as { message: string }).message ?? "unknown error";
  } catch {
    return "unknown error";
  }
}
