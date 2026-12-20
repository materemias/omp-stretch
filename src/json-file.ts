// `/stretch` settings shared by every omp process. Each key has its own file, `stretch.json` for `mode`
// (where every version reads it) and `stretch-<key>.json` for the rest, so two sessions saving different
// keys at once never write the same file and neither loses its change.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

/** The file holding `key`. */
export const fileOf = (dir: string, key: string) => join(dir, key === "mode" ? "stretch.json" : `stretch-${key}.json`);

/** The object in `path`, unknown keys included; `{}` when the file does not exist. Throws when it is unreadable. */
export function readJson(path: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return {};
    throw error;
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const readOrEmpty = (path: string) => {
  try {
    return readJson(path);
  } catch {
    return {};
  }
};

/** Each of `keys` from its own file, else from `stretch.json`, where 0.10.0 saved them all; a broken file reads as empty. */
export function readSettings(dir: string, keys: readonly string[]): Record<string, unknown> {
  const all = readOrEmpty(fileOf(dir, "mode"));
  for (const key of keys) {
    const own = readOrEmpty(fileOf(dir, key));
    if (key in own) all[key] = own[key];
  }
  return all;
}

/**
 * Each key of `change` merged into its own file, unknown keys there included, written whole and renamed
 * into place, so a reader never sees half a file. A file that cannot be read is not overwritten.
 */
export function saveSettings(dir: string, change: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(change)) {
    const path = fileOf(dir, key);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ ...readJson(path), [key]: value })}\n`);
    renameSync(temp, path);
  }
}
