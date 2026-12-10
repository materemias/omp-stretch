// tern-awui bundles `omp-stretch/stretch-core` into its web app and syncs open stretches with the Tern
// pane by key. A failure here breaks tern-awui: change its web/stretch.test.ts and its dependency pin with it.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import pkg from "../package.json";
import * as core from "../stretch-core.ts";

const ROOT = dirname(import.meta.dir);
const CORE = join(ROOT, "src", "core");

// Their imports also leave out `.ts`: tern-awui's tsc checks these files and does not allow the extension.
test("stretch-core and src/core import only src/core, so a browser bundle can take them whole", async () => {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const files = [join(ROOT, "stretch-core.ts"), ...readdirSync(CORE).filter(name => name.endsWith(".ts")).map(name => join(CORE, name))];
  const outside: string[] = [];
  for (const file of files) {
    for (const { path } of transpiler.scanImports(await Bun.file(file).text())) {
      const isInCore = path.startsWith(".") && resolve(dirname(file), path).startsWith(CORE + sep);
      if (!isInCore || path.endsWith(".ts")) outside.push(`${file}: ${path}`);
    }
  }
  expect(outside).toEqual([]);
});

test("stretch-core is exported with every value tern-awui imports", () => {
  expect(pkg.exports["./stretch-core"]).toBe("./stretch-core.ts");
  const used = ["DEEPEN", "isLinkable", "KEY_SEPARATOR", "lengthOf", "linkedMarkdown", "parse", "streamingView", "stretches", "TWINKLE_MS", "withAnswers", "writeOpen"];
  expect(used.filter(name => !(name in core))).toEqual([]);
});

test("keys name nesting with ` › ` and repeats with `~2`, as the phone names them", () => {
  const keys = (text: string) => core.stretches(core.parse(text)).map(s => s.key);
  expect(keys("{{a|a {{b|b x}}}} and {{a|a y}}")).toEqual(["a", "a › b", "a~2"]);
  expect(keys("{{a|a 1}} {{a|a 2}} {{a~2|a~2 3}}")).toEqual(["a", "a~2", "a~2~2"]);
  expect(keys("{{a › b|x}} {{a|{{b|y}}}}")).toEqual(["a > b", "a", "a › b"]);
});
