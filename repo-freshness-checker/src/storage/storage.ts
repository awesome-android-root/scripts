import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Write `contents` to `path` atomically: a temporary file in the same
 * directory is written first and renamed over the target, so readers never
 * observe a partial file and an interrupted write cannot destroy an existing
 * one. `mode` defaults to 0600; reports pass 0644.
 */
export async function writeTextAtomic(
  path: string,
  contents: string,
  mode = 0o600,
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, {
      encoding: "utf8",
      mode,
      flag: "wx",
    });
    if (process.platform !== "win32") await chmod(temporary, mode);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
