// The release workflow publishes a version's CHANGELOG.md section verbatim as its GitHub release notes.
import { expect, test } from "bun:test";

const HEADINGS = ["### Breaking", "### Features", "### Fixes", "### Docs", "### Internal"];
const LINK = /\[([^\]]*)\]\([^)]*\)/g;

/** Why `entry` (one `- ` line, without the dash) is not a one-sentence, present-tense changelog entry. */
function problems(entry: string): string[] {
  const text = entry.replace(LINK, "$1");
  return [
    text.length > 100 && `${text.length} chars, max 100`,
    /[a-z0-9)`'"]\. +[A-Z`]|; /.test(text) && "more than one sentence",
    /\b(no longer|instead of|used to|anymore|which could|which caused)\b/i.test(text) && "tells the old behavior: state it as it is now",
  ].filter((problem): problem is string => problem !== false);
}

test("each Unreleased entry is one short sentence under a known heading", async () => {
  const changelog = await Bun.file(`${import.meta.dir}/../CHANGELOG.md`).text();
  const unreleased = changelog.split(/^## /m).find(section => section.startsWith("Unreleased\n"));
  expect(unreleased).toBeDefined();
  const found = unreleased!.split("\n").flatMap(line => {
    if (line.startsWith("### ")) return HEADINGS.includes(line.trim()) ? [] : [`unknown heading: ${line}`];
    if (line.startsWith("- ")) return problems(line.slice(2)).map(problem => `${problem}: ${line}`);
    return line.trim() === "" || line === "Unreleased" ? [] : [`not an entry: ${line}`];
  });
  expect(found).toEqual([]);
});
