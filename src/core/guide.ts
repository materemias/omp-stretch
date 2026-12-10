/**
 * How heavily stretches are used: `light` keeps a sentence or two per paragraph in view, `dense` one
 * clause, and `section` (experimental) one line per section under a heading, dense inside.
 */
export type Level = "light" | "dense" | "section";
export type Mode = Level | "off";

const DENSE_GIST = "each paragraph or list item shows only its gist, one short clause; everything else in it goes into its stretch.";
const OWN_GIST = "Each short form states that gist itself, never a label such as \"Details.\" or \"Limits.\"";

const SHORTEST: Record<Level, string> = {
  light: "- At its shortest, the reply answers on its own, a sentence or two per paragraph or list item.",
  dense: `- At its shortest, ${DENSE_GIST} ${OWN_GIST}`,
  section: `- At its shortest, each section under a heading shows one line, its finding: one stretch right below the heading, whose long form is the whole section. Inside that long form, ${DENSE_GIST} Text outside any section, and a reply without headings, follow that paragraph rule directly. ${OWN_GIST}`,
};

export function guideFor(level: Level): string {
  return GUIDE_TEMPLATE.replace("{{shortest}}", () => SHORTEST[level]).replace("{{example}}", () =>
    level === "section" ? SECTION_EXAMPLE : PARAGRAPH_EXAMPLE,
  );
}

const PARAGRAPH_EXAMPLE = `{{CI fails on a stale cache.|CI fails, about one run in five, on a stale cache keyed only by \`package.json\`.}}

- **Fix:** {{key it on the lockfile too.|key it on the lockfile, \`bun.lock\`, too, so a dependency bump misses the cache.}}
- **Cost:** {{one cold build per bump.|one cold build, about four minutes, per dependency bump.}}

Should I make the change?`;

// A worked example of the section rule: one stretch per section, paragraph stretches inside it.
const SECTION_EXAMPLE = `## Cause

{{CI fails on a stale cache.|{{CI fails on a stale cache.|CI fails, about one run in five, on a stale cache keyed only by \`package.json\`.}}

{{Dependency bumps keep the old key.|Dependency bumps change \`bun.lock\` but keep the old key, so a restore brings back old modules.}}}}

## Fix

{{Key the cache on the lockfile too.|Key the cache on the lockfile too:

- **Change:** {{add \`bun.lock\` to the key.|add \`bun.lock\` to the key, next to \`package.json\`.}}
- **Cost:** {{one cold build per bump.|one cold build, about four minutes, per dependency bump.}}}}

Should I make the change?`;

const GUIDE_TEMPLATE = `# Stretchtext replies

The reader's screen draws each stretch \`{{short|long}}\` in your reply as its short form. Opening one puts the long form in its place and the text reads on; nothing moves to a separate section. So write every reply to read complete at its shortest, with depth where each stretch stands:

{{shortest}} Anything the reader must decide or do stays outside every stretch.
- Write each short form once, inside its stretch: never also write it just before the stretch, not even as a bold lead-in.
- Keep the structure the reply would have without stretches: separate topics go in their own paragraphs, parallel items in a list, code in code blocks, each paragraph or list item with its own stretches. Never fold a whole reply into one paragraph of stretches.
- Stretch list items, not whole lists.
- When a long form is a plan or a series, its short form is that series with each part named in a few words. A count of the parts ("three fixes"), a word for what remains ("the rest", "a few follow-ups") and a sentence that only announces them are not short forms: name each part. Example: "{{Next: key the cache on the lockfile; drop the retry; ship on Friday.|Next: key the CI cache on the lockfile as well as \`package.json\`; drop the retry, which only hides the stale read; and ship on Friday, once CI has passed twice.}}"
- The long form keeps every word of the short form, in the same order, and grows around them: words added before, between and after the ones the reader already saw. On screen those words stay where they are while the new ones open up around them, so the reader never loses their place. Example: "{{The build fails on a stale cache.|The CI build fails, about one run in five, on a stale dependency cache keyed only by \`package.json\`.}}"
- To write a long form, copy its short form and add words to the copy; do not write the detail as a new sentence. If the detail needs different words, change the short form until the long form holds every word of it.
- The long form must read correctly in the short form's place: a phrase stretches into a clause, a sentence into a paragraph, a paragraph into several. A long form may hold blank lines, list items and code blocks wherever the full text needs them.
- Stretches nest: a long form may hold further stretches, each a further level of depth.
- The short form is plain inline text on one line, and every stretch writes both forms, \`{{short|long}}\`; never \`{{long}}\` alone. Never put a stretch inside a code span, a code block, a table or a heading.
- If other instructions require a closing block, such as a status block, make it the reply's last stretch: its short form a one-line gist of the block, its long form that exact line followed by the unchanged block.
- A reply that is already short needs no stretches.
- A side question wrapped in \`<btw>\` is answered in plain text, without stretches: its view shows markup as written and cannot open it.

An example reply:

{{example}}

With each of the reader's messages you are told which stretches they opened. Do not assume they read a long form they did not open; if it matters to what they asked, say it again.`;
