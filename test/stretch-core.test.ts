import { describe, expect, test } from "bun:test";
import { clickRoot, DEEPEN, guideFor, guideMissed, isPlainReply, KEY_SEPARATOR, lengthOf, linkedMarkdown, type LinkView, notedMode, parse, parseClick, PLAIN_REMINDER, promptTransition, readNote, spliceAnswer, streamingView, stretches, withAnswers, writeOpen } from "../stretch-core.ts";

const closed: LinkView = { href: (op, index) => `u/${op}/${index}`, isOpen: () => false };

describe("parse", () => {
  test("full shows long forms, nested keys carry the parent", () => {
    const parts = parse("A {{cache|stale {{cache key|cache key from `package.json`}} cache}} here.");
    expect(writeOpen(parts)).toBe("A stale cache key from `package.json` cache here.");
    expect(stretches(parts).map(s => s.key)).toEqual(["cache", "cache › cache key"]);
  });

  test("braces inside code never open a stretch", () => {
    const text = "Use `{{a|b}}` and\n```\n{{x|y}}\n```\n";
    expect(stretches(parse(text))).toHaveLength(0);
  });

  test("a backtick without its closing run is text, so stretches after it still open", () => {
    const open = (text: string) => stretches(parse(text)).filter(s => s.isClosed).length;
    expect(open("Press the ` key. {{Cache fails.|The cache fails often.}}")).toBe(1);
    expect(open("``a ``` b`` {{short|long}}")).toBe(1);
  });

  test("a long form may close on its code fence's closing line", () => {
    const parts = parse("{{Run.|Run:\n```sh\nmake\n```}} after");
    expect(stretches(parts)[0]?.isClosed).toBe(true);
    // `after` starts its own line: on the fence line it would keep the code block open.
    expect(writeOpen(parts)).toBe("Run:\n```sh\nmake\n```\n after");
  });

  test("only inside a long form do braces after a closing fence close it, spaces before them allowed", () => {
    const shorts = (text: string) => stretches(parse(text)).map(s => s.short);
    expect(shorts("{{Run.|Run:\n```\nmake\n``` }}\nthen {{c|d}}")).toEqual(["Run.", "c"]);
    expect(shorts("{{a|{{b|see\n~~~~\ncode\n~~~~ }} }}\nthen {{c|d}}")).toEqual(["a", "b", "c"]);
    // Outside a stretch, ```}} does not close the block: the rest of the reply stays code.
    expect(shorts("```\ncode\n```}}\n{{a|b}}")).toEqual([]);
  });

  test("keys stay unique: a written `a~2` and a separator inside a short form", () => {
    expect(stretches(parse("{{a|a 1}} {{a|a 2}} {{a~2|a~2 3}}")).map(s => s.key)).toEqual(["a", "a~2", "a~2~2"]);
    expect(stretches(parse("{{a › b|x}} {{a|{{b|y}}}}")).map(s => s.key)).toEqual(["a > b", "a", "a › b"]);
  });

  test("final renderers preserve no-pipe placeholders, including unfinished ones", () => {
    for (const text of ["{{name}}", "{{}}", "{{name"]) {
      expect(writeOpen(parse(text))).toBe(text);
      expect(linkedMarkdown(parse(text), closed)).toBe(text);
    }
  });

  test("a sentence written without its short form opens from the words before it", () => {
    const text = "2. No automatic backup {{(the `hindsight-data` volume).}}\n3. Not checked. {{My test reply went into a thread.}}";
    expect(linkedMarkdown(parse(text), closed)).toBe("2. [No automatic backup](u/open/0)\n3. [Not checked.](u/open/1)");
    expect(writeOpen(parse(text))).toBe(
      "2. No automatic backup (the `hindsight-data` volume).\n3. Not checked. My test reply went into a thread.",
    );
    for (const text of ["{{ user.name }}", "{{#if done}}", "{{name.}}", "{{a b}}"]) expect(writeOpen(parse(text))).toBe(text);
  });

  test("a sentence written without its short form takes ✦ answers", () => {
    const block = "Done. {{It took a minute.}}";
    const [stretch] = stretches(parse(block));
    const spliced = spliceAnswer(block, [], stretch!.key, "More detail.");
    expect(spliced?.key).toBe(`${stretch!.key}${KEY_SEPARATOR}${DEEPEN}`);
    const both = [{ key: stretch!.key, text: "One." }, { key: stretch!.key, text: "Two." }];
    expect(writeOpen(parse(withAnswers(block, both)))).toBe("Done. It took a minute. ✦ One. ✦ Two.");
  });

  test("fully open fallback expands valid stretches and preserves nested placeholders", () => {
    expect(writeOpen(parse("A {{short|short long {{name}} and {{nested|nested detail}}}}.")))
      .toBe("A short long {{name}} and nested detail.");
  });

  test("a gist written before its own stretch as well shows once", () => {
    expect(linkedMarkdown(parse("- **AMD is out.** {{AMD is out.|AMD is out: its data starts in 2021.}}"), closed)).toBe(
      "- [AMD is out.](u/open/0)",
    );
    expect(writeOpen(parse("Checks pass. Checks pass. {{Checks pass.|Checks pass, all 9.}}"))).toBe(
      "Checks pass. Checks pass, all 9.",
    );
    // Mid-sentence words that happen to match the short form stay.
    expect(linkedMarkdown(parse("on a stale cache {{cache|cache keyed by hash}}"), closed)).toBe(
      "on a stale cache [cache](u/open/0)",
    );
    // The line started before an earlier stretch, so " cache " is mid-sentence too.
    expect(linkedMarkdown(parse("{{Use|Use it}} cache {{cache|cache keyed by hash}}"), closed)).toBe(
      "[Use](u/open/0) cache [cache](u/open/1)",
    );
    // Code is never cut.
    expect(linkedMarkdown(parse("`let x = 1; x` {{x|x is returned}}"), closed)).toBe("`let x = 1; x` [x](u/open/0)");
    // Bold that opens before the copy and closes after the stretch keeps both marks.
    expect(writeOpen(parse("**Checks pass. {{Checks pass.|Checks pass in CI.}}**"))).toBe(
      "**Checks pass. Checks pass in CI.**",
    );
    // An underscore inside a word is not emphasis, so a snake_case copy goes too; a lone one keeps it.
    expect(linkedMarkdown(parse("config_path. {{config_path.|config_path. holds the default.}}"), closed)).toBe(
      "[config_path.](u/open/0)",
    );
    expect(writeOpen(parse("_Checks pass. {{Checks pass.|Checks pass in CI.}}_"))).toBe(
      "_Checks pass. Checks pass in CI._",
    );
  });

  test("a long form that rewrites its short form keeps it in front, so both ideas show open", () => {
    const text = "- Rule: {{I added it to CLAUDE.md.|It covers commit types and changelog headings.}}";
    expect(writeOpen(parse(text))).toBe("- Rule: I added it to CLAUDE.md. It covers commit types and changelog headings.");
    expect(linkedMarkdown(parse(text), closed)).toBe("- Rule: [I added it to CLAUDE.md.](u/open/0)");
    // Most words kept, reworded or reordered: nothing is added.
    expect(writeOpen(parse("{{The build fails on a stale cache.|The CI build breaks on a stale dependency cache.}}")))
      .toBe("The CI build breaks on a stale dependency cache.");
    // A long form opening a list goes below the short form.
    expect(writeOpen(parse("{{Three steps.|- a\n- b}}"))).toBe("Three steps.\n\n- a\n- b");
  });

  test("a stretch with an empty long form is plain text and frees its key", () => {
    const parts = parse("- Current: {{every change gets an entry.|}} {{a| }} and {{a|a b}}");
    expect(linkedMarkdown(parts, closed)).toBe("- Current: every change gets an entry. a and [a](u/open/0)");
    expect(stretches(parts).map(s => s.key)).toEqual(["a"]);
  });

  test("a wordless short form takes on the words of its sentence before it, so they open it", () => {
    const period = parse("I changed a.ts. It merged 3 days ago{{.|, in #218, after review.}} Next.");
    expect(linkedMarkdown(period, closed)).toBe("I changed a.ts. [It merged 3 days ago.](u/open/0) Next.");
    expect(writeOpen(period)).toBe("I changed a.ts. It merged 3 days ago, in #218, after review. Next.");
    expect(stretches(period).map(s => s.short)).toEqual(["It merged 3 days ago."]);
    const empty = parse("- **Fix:** Done. {{|The hidden detail.}}");
    expect(linkedMarkdown(empty, closed)).toBe("- **Fix:** [Done.](u/open/0)");
    expect(writeOpen(empty)).toBe("- **Fix:** Done. The hidden detail.");
    expect(writeOpen(parse("Done. {{|- first\n- second}}"))).toBe("Done.\n\n- first\n- second");
  });

  test("a wordless short form with no words to take on is drawn open, and an empty one stays text", () => {
    expect(linkedMarkdown(parse("{{|Hidden.}} and - {{.|x}}"), closed)).toBe("Hidden. and - x");
    expect(linkedMarkdown(parse("Run `make`{{.|, twice.}}"), closed)).toBe("Run `make`, twice.");
    const plain = parse("It merged{{.|}} ok");
    expect(linkedMarkdown(plain, closed)).toBe("It merged. ok");
    expect(stretches(plain)).toHaveLength(0);
    // A lead-in ending in a colon would show only the label and hide what it introduces.
    expect(linkedMarkdown(parse("- **Not committed:** {{the edits sit in main beside yours.}}"), closed)).toBe(
      "- **Not committed:** the edits sit in main beside yours.",
    );
    // Piped, its long form starting a list goes below the label.
    expect(linkedMarkdown(parse("Steps: {{|- first\n- second}}"), closed)).toBe("Steps:\n\n- first\n- second");
  });

  test("a lead-in keeps one period, leaves symbol short forms alone, and stays out of its parent's words", () => {
    expect(stretches(parse("Fixed the bug.{{.|x y}} Next")).map(s => s.short)).toEqual(["Fixed the bug."]);
    expect(linkedMarkdown(parse("See {{→|the details}}."), closed)).toBe("See [→](u/open/0).");
    const nested = parse("Fixed it{{.|, and also{{.|, more.}}}}");
    expect(stretches(nested).map(s => s.short)).toEqual(["Fixed it.", "and also."]);
    expect(writeOpen(nested)).toBe("Fixed it, and also, more.");
    // Cut off mid-stretch: the long form drawn open still starts with the borrowed words.
    expect(linkedMarkdown(parse("It merged{{.|, in #218"), closed)).toBe("It merged, in #218");
  });
});

describe("streamingView", () => {
  test("hides long forms, including one still being written", () => {
    expect(streamingView(parse("A {{b|b long}} c {{d|d half"))).toBe("A b c d");
  });

  test("preserves completed placeholders but hides incomplete markup", () => {
    expect(streamingView(parse("A {{name}} {{}} {{short"))).toBe("A {{name}} {{}} short");
    expect(streamingView(parse("A {{"))).toBe("A ");
  });
});

describe("linkedMarkdown", () => {
  test("a closed stretch is a link on its short form, brackets escaped", () => {
    expect(linkedMarkdown(parse("See {{the [docs](x)|the long docs}}."), closed)).toBe(
      "See [the docs (x)](u/open/0).",
    );
  });

  test("an open stretch shows its long form and a close link; nested ones stay closed", () => {
    const parts = parse("{{a|x a {{b|b y}} z}}.");
    const view: LinkView = { ...closed, isOpen: key => key === "a" };
    expect(linkedMarkdown(parts, view)).toBe("x a [b](u/open/1) z [«](u/close/0).");
  });

  test("a stretch the reader cannot open is drawn open, so an aborted reply hides nothing", () => {
    expect(linkedMarkdown(parse("Start {{short|long text cut off"), closed)).toBe("Start long text cut off");
    expect(linkedMarkdown(parse("{{two\nlines|whole paragraph}}"), closed)).toBe("whole paragraph");
  });

  test("a growing stretch starts at its short form's words and ends at its long form", () => {
    const parts = parse("{{fails on cache.|The CI build fails often on a stale cache.}}");
    const at = (progress: number) => linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key: "fails on cache.", progress } });
    expect(at(0)).toBe("fails on cache. [«](u/close/0)");
    expect(at(1)).toBe("The CI build fails often on a stale cache. [«](u/close/0)");
  });

  test("a growth starts at the short form's words even where the long form dropped them", () => {
    const at = (text: string, key: string, progress: number) =>
      linkedMarkdown(parse(text), { ...closed, isOpen: () => true, growing: { key, progress } });
    expect(at("{{Retry it.|Run the job again after the lock clears.}}", "Retry it.", 0)).toBe("Retry it. [«](u/close/0)");
    expect(at("{{見て|これを見てください}}", "見て", 0)).toBe("見て [«](u/close/0)");
    expect(at("{{fix the old cache|fix the cache}}", "fix the old cache", 0)).toBe("fix the old cache [«](u/close/0)");
    expect(at("{{fix the old cache|fix the cache}}", "fix the old cache", 1)).toBe("fix the cache [«](u/close/0)");
  });

  test("a shared word keeps the short form's spelling until a word arrives beside it", () => {
    const parts = parse("{{Index on orders.|Add an index on orders, then vacuum.}}");
    const at = (progress: number) => linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key: "Index on orders.", progress } });
    expect(at(0)).toBe("Index on orders. [«](u/close/0)");
    expect(at(0.4)).toBe("an index on orders, then [«](u/close/0)");
    expect(at(1)).toBe("Add an index on orders, then vacuum. [«](u/close/0)");
  });

  test("an identifier stays in place while its call's arguments grow after it", () => {
    const parts = parse("{{Index orders.|Index orders(organization_id, created_at) now.}}");
    const at = (progress: number) => linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key: "Index orders.", progress } });
    expect(at(0)).toBe("Index orders. [«](u/close/0)");
    expect(at(0.3).trimEnd()).toBe("Index orders(organization_id, [«](u/close/0)");
    expect(at(1)).toBe("Index orders(organization_id, created_at) now. [«](u/close/0)");
    // Only the growth splits a call: pacing, repeated gists and kept short forms see it whole.
    expect(lengthOf(["orders(a) rows[0]"])).toBe(2);
    expect(linkedMarkdown(parse("Call run(a) now. {{Call run(a) now.|Call run(a) now, then wait.}}"), closed)).toBe("[Call run(a) now.](u/open/0)");
    expect(writeOpen(parse("{{parse(text) fails|It fails on empty input}}"))).toBe("It fails on empty input");
    const empty = parse("{{Run.|First run() it.}}");
    expect(linkedMarkdown(empty, { ...closed, isOpen: () => true, growing: { key: "Run.", progress: 0 } })).toBe("Run. [«](u/close/0)");
    expect(linkedMarkdown(empty, { ...closed, isOpen: () => true, growing: { key: "Run.", progress: 1 } })).toBe("First run() it. [«](u/close/0)");
    // A short form holding the call itself: its `()` neither doubles nor drops out while words arrive.
    const both = (text: string, key: string) =>
      [0, 0.2, 0.4, 0.55, 0.7, 0.9].map(progress =>
        linkedMarkdown(parse(text), { ...closed, isOpen: () => true, growing: { key, progress } }),
      );
    for (const drawn of both("{{Call run() now.|Call the old run() now.}}", "Call run() now.")) {
      expect(drawn).toContain("run() ");
      expect(drawn).not.toContain("()()");
    }
    for (const drawn of both("{{Call run() now.|First call run() now, then wait a while.}}", "Call run() now.")) {
      expect(drawn).toContain("run()");
    }
    // A call the short form holds whole starts whole, and anchors on the copy beside its neighbours.
    for (const drawn of both("{{run() hangs.|A run of run() hangs.}}", "run() hangs.")) expect(drawn).toContain("run() hangs.");
    expect(both("{{parse(text) fails.|The parse step breaks: parse(text) fails.}}", "parse(text) fails.")[0]).toBe("parse(text) fails. [«](u/close/0)");
  });

  test("code or emphasis split across two shared words stays paired while it grows", () => {
    for (const [text, key] of [
      ["{{Run git status first.|Run the `git status` first.}}", "Run git status first."],
      ["{{The cache fails.|Today **the cache** fails.}}", "The cache fails."],
      ["{{Use **git status** now.|Use extra git status now.}}", "Use **git status** now."],
    ] as const) {
      for (const progress of [0, 0.3, 0.55, 0.75, 0.9]) {
        const drawn = linkedMarkdown(parse(text), { ...closed, isOpen: () => true, growing: { key, progress } });
        expect(drawn.split("`").length % 2).toBe(1);
        expect(drawn.split("**").length % 2).toBe(1);
      }
    }
  });

  test("a snake_case word keeps the short form's spelling until words arrive beside it", () => {
    const parts = parse("{{Drop User_id.|Then drop the user_id column.}}");
    expect(linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key: "Drop User_id.", progress: 0 } })).toBe("Drop User_id. [«](u/close/0)");
  });

  test("a link grows whole, anchored by its label's words", () => {
    const parts = parse("{{The forum says so.|The [forum thread](https://x.io/t/1) says so, per the maintainers.}}");
    const key = "The forum says so.";
    for (const progress of [0, 0.3, 0.6, 1]) {
      const drawn = linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key, progress } });
      expect(drawn).toContain("The [forum thread](https://x.io/t/1) says so");
    }
  });

  test("a link whose target holds parentheses or a title grows whole", () => {
    for (const link of ["[thread](https://en.wikipedia.org/wiki/A_(b))", '[thread](https://example.com "the title")']) {
      const parts = parse(`{{The thread says so.|The ${link} says so, per the maintainers.}}`);
      const key = "The thread says so.";
      for (const progress of [0, 0.3, 0.6, 1]) {
        const drawn = linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key, progress } });
        expect(drawn).toContain(`The ${link} says so`);
      }
    }
  });

  test("inside inline code, and for an unbalanced target, links split as they did before titles and parentheses", () => {
    // A titled link in code grows word by word, as before; outside code it is one token.
    const inCode = parse('{{Run it.|Run `[x](https://example.com "the title")` it.}}');
    const growing = { ...closed, isOpen: () => true, growing: { key: "Run it.", progress: 0.2 } };
    expect(linkedMarkdown(inCode, growing)).toBe("Run `[x](https://example.com it. [«](u/close/0)");
    expect(lengthOf(['[x](https://example.com "the title")'])).toBe(1);
    expect(lengthOf(["`[x](https://en.wikipedia.org/wiki/A_(b))`"])).toBe(3);
    expect(lengthOf(["`[x](a)` and [y](https://en.wikipedia.org/wiki/A_(b))"])).toBe(5);
    expect(lengthOf(["see [x](a(b) now"])).toBe(3);
  });

  test("a file's name stays in place as it grows into its path; a URL's last part does not anchor", () => {
    const parts = parse("{{Edit core.ts.|Edit src/lib/core.ts, then https://x.io/core.ts.}}");
    const at0 = linkedMarkdown(parts, { ...closed, isOpen: () => true, growing: { key: "Edit core.ts.", progress: 0 } });
    expect(at0).toStartWith("Edit src/lib/core.ts");
    expect(at0).not.toContain("https://");
  });
});

describe("linkedMarkdown structure", () => {
  test("paragraphs and list items keep their own links, and an open long form keeps its list", () => {
    const parts = parse("{{A|A:\n\n- one\n- two}}\n\n- {{x|x long}}\n- y");
    expect(linkedMarkdown(parts, closed)).toBe("[A](u/open/0)\n\n- [x](u/open/1)\n- y");
    expect(linkedMarkdown(parts, { ...closed, isOpen: key => key === "A" })).toBe(
      "A:\n\n- one\n- two [«](u/close/0)\n\n- [x](u/open/1)\n- y",
    );
  });

  test("a long form ending in a code block keeps its closing fence; « gets its own paragraph", () => {
    const parts = parse("{{Run it.|Run it:\n\n```sh\nmake\n```\n}}\n\nThen read the log.");
    expect(linkedMarkdown(parts, { ...closed, isOpen: () => true })).toBe(
      "Run it:\n\n```sh\nmake\n```\n\n[«](u/close/0)\n\n\nThen read the log.",
    );
  });
});

describe("parseClick", () => {
  test("reads a stretch link's path", () => {
    expect(parseClick("open/1792/0/2")).toEqual({ op: "open", timestamp: 1792, blockIndex: 0, index: 2 });
    expect(parseClick("deepen/5/1/0")?.op).toBe("deepen");
  });

  test("rejects what the model could write that is not a stretch link", () => {
    for (const path of ["delete/all", "open/1/2", "open/1/2/3/4", "open/-1/0/0", "open/1/0/0?x", "open/1/0/1e3", ""]) {
      expect(parseClick(path)).toBeUndefined();
    }
  });
});

describe("clickRoot", () => {
  // The Tern plugin's window.luau and host.luau walk the same chain; these pin its order.
  test("XDG_RUNTIME_DIR, then LOCALAPPDATA, then /tmp per user; empty values are skipped", () => {
    expect(clickRoot({ XDG_RUNTIME_DIR: "/run/user/1000", LOCALAPPDATA: "C:\\L", USER: "u" })).toBe("/run/user/1000/omp-stretch");
    expect(clickRoot({ XDG_RUNTIME_DIR: "", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" })).toBe("C:\\Users\\u\\AppData\\Local/omp-stretch");
    expect(clickRoot({ LOCALAPPDATA: "", USER: "u" })).toBe("/tmp/omp-stretch-u");
    expect(clickRoot({})).toBe("/tmp/omp-stretch-");
  });
});

describe("readNote", () => {
  const written = [
    { id: "1", short: "cache" },
    { id: "2", short: "key " },
  ];

  test("names opened and unopened stretches", () => {
    expect(readNote(written, new Set(["1"]))).toBe(
      'Stretchtext: since your last reply the reader opened "cache"; they did not open "key"',
    );
  });

  test("says when nothing was opened, and stays silent without stretches", () => {
    expect(readNote(written, new Set())).toContain("opened no stretch");
    expect(readNote([], new Set())).toBeUndefined();
  });
});

describe("promptTransition", () => {
  const written = [{ id: "1", short: "cache" }];
  const opened = new Set(["1"]);

  test("swaps guides between levels and announces the new level", () => {
    const pairs = [["dense", "light"], ["light", "dense"], ["dense", "section"], ["section", "light"]] as const;
    for (const [before, after] of pairs) {
      const result = promptTransition(["base", guideFor(before)], after, after, [], opened);
      expect(result.systemPrompt).toEqual(["base", guideFor(after)]);
      expect(result.content).toStartWith(`Stretchtext is now ${after}:`);
    }
  });

  test("off removes every guide and announces only an explicit switch", () => {
    const prompt = ["base", guideFor("dense"), guideFor("light")];
    const result = promptTransition(prompt, "off", "off", written, opened);
    expect(result.systemPrompt).toEqual(["base"]);
    expect(result.content).toBe("Stretchtext is now off: write plain replies, without {{short|long}} markup.");
    expect(promptTransition(prompt, "off", undefined, written, opened).content).toBeUndefined();
    expect(promptTransition(["base"], "off", undefined, written, opened).systemPrompt).toBeUndefined();
  });

  test("leaves one matching guide unchanged while still sending the read note", () => {
    const prompt = ["base", guideFor("dense")];
    const result = promptTransition(prompt, "dense", undefined, written, opened);
    expect(result.systemPrompt).toBeUndefined();
    expect(result.content).toBe(readNote(written, opened));
    expect(prompt).toEqual(["base", guideFor("dense")]);
    expect(promptTransition(prompt, "dense", undefined, [], opened).content).toBeUndefined();
  });

  test("combines a mode switch with the read note and removes duplicate guides", () => {
    const result = promptTransition(
      ["base", guideFor("light"), guideFor("light")], "light", "light", written, opened,
    );
    expect(result.systemPrompt).toEqual(["base", guideFor("light")]);
    expect(result.content).toBe(
      `Stretchtext is now light: at its shortest, a sentence or two per paragraph or list item. ${readNote(written, opened)}`,
    );
  });

  test("reminds the model after a long plain reply, unless a switch note already tells it", () => {
    const prompt = ["base", guideFor("dense")];
    expect(promptTransition(prompt, "dense", undefined, [], opened, true).content).toBe(PLAIN_REMINDER);
    expect(promptTransition(prompt, "dense", undefined, written, opened, true).content).toBe(`${PLAIN_REMINDER} ${readNote(written, opened)}`);
    expect(promptTransition(prompt, "light", "light", [], opened, true).content).toStartWith("Stretchtext is now light:");
    expect(promptTransition(prompt, "off", undefined, [], opened, true).content).toBeUndefined();
  });

  test("a note tells which mode it set, so a restarted omp can announce another", () => {
    for (const mode of ["light", "dense", "section"] as const) {
      expect(notedMode(promptTransition(["base"], mode, mode, [], opened).content!)).toBe(mode);
      expect(notedMode(promptTransition(["base"], mode, undefined, written, opened, true, true).content!)).toBe(mode);
    }
    expect(notedMode(promptTransition(["base"], "off", "off", [], opened).content!)).toBe("off");
    expect(notedMode(PLAIN_REMINDER)).toBeUndefined();
    expect(notedMode(readNote(written, opened)!)).toBeUndefined();
  });

  test("sends the guide as a note once, in a conversation that began without it", () => {
    const NOTE = "note";
    const user = { type: "message", message: { role: "user", content: "hi" } };
    const reply = (text: string) => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });
    const voice = { type: "custom_message", customType: "live-delegation", content: "spoken" };
    const note = (content: string) => ({ type: "custom_message", customType: NOTE, content });

    expect(guideMissed([voice, reply("ok")], NOTE, false)).toBe(true);
    expect(guideMissed([voice, reply("ok"), user, note(PLAIN_REMINDER), reply("plain")], NOTE, false)).toBe(true);
    expect(guideMissed([voice, reply("ok"), user, note(guideFor("light")), reply("plain")], NOTE, true)).toBe(false);
    expect(guideMissed([voice, reply("{{a|a b}}")], NOTE, true)).toBe(false);
    expect(guideMissed([user, reply("ok")], NOTE, false)).toBe(false);
    const skill = { type: "custom_message", customType: "skill-prompt", attribution: "user", content: "/skill:x" };
    expect(guideMissed([skill, reply("ok"), user], NOTE, false)).toBe(false);
    expect(guideMissed([user, reply("long and plain")], NOTE, true)).toBe(true);
    expect(guideMissed([], NOTE, true)).toBe(false);

    const sent = promptTransition(["base"], "dense", "dense", written, opened, true, true);
    expect(sent.content).toBe(`${guideFor("dense")}\n\n${readNote(written, opened)}`);
  });

  test("a reply is plain when its prose is long with no stretch markup, and says nothing when short", () => {
    const long = "word ".repeat(200);
    expect(isPlainReply(long)).toBe(true);
    expect(isPlainReply(`${long}{{a|a b}}`)).toBe(false);
    expect(isPlainReply(`${long}{{a|a b`)).toBe(false);
    expect(isPlainReply(`${long}\`{{a|a b}}\``)).toBe(true);
    expect(isPlainReply(`Here it is:\n\n\`\`\`sh\n${"echo hi\n".repeat(200)}\`\`\``)).toBeUndefined();
    expect(isPlainReply("Done.")).toBeUndefined();
  });

  test("the section guide's worked example has one closed stretch per section", () => {
    const example = guideFor("section").split("An example reply:\n\n")[1]!.split("\n\nWith each")[0]!;
    const outer = parse(example).filter(part => typeof part !== "string");
    expect(outer.map(s => s.short)).toEqual(["CI fails on a stale cache.", "Key the cache on the lockfile too."]);
    expect(stretches(parse(example)).every(s => s.isClosed)).toBe(true);
  });
});

describe("deepen", () => {
  const allOpen: LinkView = { href: (op, index) => `u/${op}/${index}`, isOpen: () => true, deepen: { progress: () => undefined } };
  const pressed = (elapsedMs: number, partial: string): LinkView => ({
    ...allOpen,
    deepen: { progress: key => (key === "a" ? { elapsedMs, partial } : undefined) },
  });

  test("a fully open stretch gets ✦ before its «, once everything inside it is open too", () => {
    const parts = parse("{{a|a {{b|b x}} y}}");
    expect(linkedMarkdown(parts, allOpen)).toBe("a b x [✦](u/deepen/1) [«](u/close/1) y [✦](u/deepen/0) [«](u/close/0)");
    const bClosed = { ...allOpen, isOpen: (key: string) => key === "a" };
    expect(linkedMarkdown(parts, bClosed)).toBe("a [b](u/open/1) y [«](u/close/0)");
  });

  test("stretches ending on the same word share the innermost «", () => {
    const parts = parse("{{a|a {{b|b {{c|c x}}}}}} and {{d|d y}}");
    expect(linkedMarkdown(parts, allOpen)).toBe("a b c x [✦](u/deepen/2) [«](u/close/2) and d y [✦](u/deepen/3) [«](u/close/3)");
    // With c closed, b ends on c's link, not on a «: b gets its own, and a shares it.
    const cClosed = { ...allOpen, isOpen: (key: string) => key !== "a › b › c" };
    expect(linkedMarkdown(parts, cClosed)).toBe("a b [c](u/open/2) [«](u/close/1) and d y [✦](u/deepen/3) [«](u/close/3)");
  });

  test("a running press twinkles with its seconds until words arrive, then streams them in place", () => {
    const parts = parse("{{a|a long}}");
    expect(linkedMarkdown(parts, pressed(0, ""))).toBe("a long ✧ 0s [«](u/close/0)");
    expect(linkedMarkdown(parts, pressed(3_400, ""))).toBe("a long ✷ 3s [«](u/close/0)");
    // Stretches show only their short forms while streaming, as in a streaming reply: no half-written long form.
    expect(linkedMarkdown(parts, pressed(5_000, "✦ More {{b|b detail}} and {{c|c "))).toBe(
      "a long ✦ More b and c ✷ [«](u/close/0)",
    );
  });

  test("an answer goes in last inside its stretch, so earlier keys stay, and answers to answers nest", () => {
    const text = "{{a|a {{b|b x}} y}} and {{c|c z}}";
    const once = withAnswers(text, [{ key: "a › b", text: "more" }]);
    expect(once).toBe("{{a|a {{b|b x {{✦|✦ more}}}} y}} and {{c|c z}}");
    const twice = withAnswers(text, [{ key: "a › b › ✦", text: "deeper" }, { key: "a › b", text: "more" }]);
    expect(stretches(parse(twice)).map(s => s.key)).toEqual(["a", "a › b", "a › b › ✦", "a › b › ✦ › ✦", "c"]);
    expect(writeOpen(parse(twice))).toBe("a b x ✦ more ✦ deeper y and c z");
  });

  test("an answer after a long form ending in a code fence starts its own paragraph", () => {
    const text = withAnswers("{{Run.|Run:\n```sh\nmake\n```}} after", [{ key: "Run.", text: "more" }]);
    expect(writeOpen(parse(text))).toBe("Run:\n```sh\nmake\n```\n\n✦ more after");
  });

  test("an answer after a long form ending in a table starts its own paragraph, saved or streaming", () => {
    // GFM would take inline text after the last row as one more cell and drop it.
    for (const table of ["| Name |\n| --- |\n| value |\n", "Name | Value\n--- | ---\na | b |"]) {
      const block = `{{Results|Results:\n\n${table}}} Done.`;
      expect(writeOpen(parse(withAnswers(block, [{ key: "Results", text: "More detail." }])))).toBe(
        `Results:\n\n${table.trimEnd()}\n\n✦ More detail. Done.`,
      );
      const view = { ...closed, isOpen: () => true, deepen: { progress: () => ({ elapsedMs: 0, partial: "More detail." }) } };
      const streaming = linkedMarkdown(parse(block), view);
      expect(streaming).toContain(`${table.trimEnd()}\n\n✦ More detail.`);
    }
  });

  test("a delimiter row inside a code fence is not a table, so the answer stays inline", () => {
    const block = "{{Run|Run:\n```\na | b\n--- | ---\n```\nThen check it.}} Done.";
    expect(writeOpen(parse(withAnswers(block, [{ key: "Run", text: "More." }])))).toBe(
      "Run:\n```\na | b\n--- | ---\n```\nThen check it. ✦ More. Done.",
    );
  });

  test("a second answer to the same stretch goes in after the first and is accepted", () => {
    const block = "{{a|a long}} rest";
    const first = [{ key: "a", text: "first" }];
    expect(writeOpen(parse(withAnswers(block, [...first, { key: "a", text: "second" }])))).toBe("a long ✦ first ✦ second rest");
    expect(spliceAnswer(block, first, "a", "second")?.key).toBe("a › ✦~2");
  });

  test("an answer that would not stay inside its own stretch is refused", () => {
    const block = "{{p|p long}} tail `later` {{q|q z}}";
    const ok = spliceAnswer(block, [], "p", "  ✦ More {{x|x y}}.  ");
    expect(ok && { text: ok.text, key: ok.key, nested: ok.nested.map(s => s.key) }).toEqual({
      text: "More {{x|x y}}.",
      key: "p › ✦",
      nested: ["p › ✦ › x"],
    });
    // A stray }}, an unclosed fence, a lone backtick pairing with the later code span, broken or empty.
    for (const reply of ["see a}} b", "x\n```sh\nmake", "a ` b", "More {{x|x y", "   "]) {
      expect(spliceAnswer(block, [], "p", reply)).toBeUndefined();
    }
  });

  test("✦ waits until its stretch has grown open", () => {
    const view = { ...allOpen, growing: { key: "a", progress: 0.5 } };
    expect(linkedMarkdown(parse("{{a|a long}}"), view)).not.toContain("deepen");
  });
});
