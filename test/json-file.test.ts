import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSettings, saveSettings } from "../src/json-file.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-stretch-settings-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

test("sessions saving mode and motion at the same time keep both", async () => {
  const dir = scratch();
  const module = join(import.meta.dir, "../src/json-file.ts");
  // Separate processes, as two omp sessions are; each imports the module under test by its path.
  const writer = (key: string, values: string[]) =>
    Bun.spawn([
      "bun",
      "-e",
      `const { saveSettings } = await import(${JSON.stringify(module)}); for (const v of ${JSON.stringify(values)}) saveSettings(${JSON.stringify(dir)}, { ${key}: v });`,
    ]);
  const runs = Array.from({ length: 40 }, (_, n) => (n % 2 ? "fast" : "instant"));
  const codes = await Promise.all([writer("mode", runs.map(() => "dense")), writer("motion", runs)].map(w => w.exited));
  expect(codes).toEqual([0, 0]);
  expect(readSettings(dir, ["motion"])).toEqual({ mode: "dense", motion: "fast" });
});

test("mode stays in stretch.json beside keys other versions wrote there", () => {
  const dir = scratch();
  writeFileSync(join(dir, "stretch.json"), JSON.stringify({ mode: "off", future: 1 }));
  saveSettings(dir, { mode: "light" });
  expect(JSON.parse(readFileSync(join(dir, "stretch.json"), "utf8"))).toEqual({ mode: "light", future: 1 });
});

test("a motion saved by 0.10.0 in stretch.json still reads until motion is saved again", () => {
  const dir = scratch();
  writeFileSync(join(dir, "stretch.json"), JSON.stringify({ mode: "off", motion: "instant" }));
  expect(readSettings(dir, ["motion"])).toEqual({ mode: "off", motion: "instant" });
  saveSettings(dir, { motion: "fast" });
  expect(readSettings(dir, ["motion"])).toEqual({ mode: "off", motion: "fast" });
});

test("a file that cannot be parsed is not overwritten", () => {
  const dir = scratch();
  writeFileSync(join(dir, "stretch.json"), "{ broken");
  expect(() => saveSettings(dir, { mode: "off" })).toThrow();
  expect(readFileSync(join(dir, "stretch.json"), "utf8")).toBe("{ broken");
});
