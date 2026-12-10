import { expect, test } from "bun:test";
import fc from "fast-check";
import { CURRENT, installUpdate } from "../src/update.ts";

// 5ea428d: "already the latest" looked only at the running version, so an install this process had not
// loaded yet, from this upgrade or an earlier one, was reported as nothing to do.
test("only an install that stayed at the loaded version is already the latest", async () => {
  const version = fc.constantFrom(CURRENT, "0.1.0", "99.0.0");
  await fc.assert(
    fc.asyncProperty(version, version, async (before, after) => {
      let installed = before;
      const exec = async (command: string, args: string[]) => {
        const line = args.join(" ");
        if (line.startsWith("plugin upgrade")) installed = after;
        if (line === "plugin list --json") {
          const entries = [{ scope: "user", installPath: `/p/omp-stretch___${installed}`, version: installed }];
          return { stdout: JSON.stringify({ marketplace: [{ id: "omp-stretch@omp-stretch", entries }] }), stderr: "", code: 0 };
        }
        // No Tern here: `tern plugin dir` fails, so nothing is relinked.
        return { stdout: "", stderr: "", code: command === "tern" ? 1 : 0 };
      };
      expect(await installUpdate(exec)).toBe(
        before === CURRENT && after === CURRENT
          ? `omp-stretch ${CURRENT} is already the latest.`
          : `omp-stretch ${after} is installed; restart omp to load it.`,
      );
    }),
  );
});
