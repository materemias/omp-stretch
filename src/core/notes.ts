import { guideFor, type Level, type Mode } from "./guide";
import { parse, stretches } from "./parse";

/** The note sent with the reader's next message: which stretches of the last reply they opened. */
export function readNote(written: { id: string; short: string }[], opened: ReadonlySet<string>): string | undefined {
  if (written.length === 0) return undefined;
  const quote = (list: { short: string }[]) => list.map(s => `"${s.short.trim()}"`).join(", ");
  const yes = written.filter(s => opened.has(s.id));
  const no = written.filter(s => !opened.has(s.id));
  if (yes.length === 0) {
    return "Stretchtext: the reader opened no stretch of your last reply; they read only its short forms.";
  }
  return `Stretchtext: since your last reply the reader opened ${quote(yes)}${no.length > 0 ? `; they did not open ${quote(no)}` : ""}`;
}

const ALL_GUIDES = [guideFor("light"), guideFor("dense"), guideFor("section")];
const SWITCH_NOTE: Record<Level, string> = {
  light: "Stretchtext is now light: at its shortest, a sentence or two per paragraph or list item.",
  dense: "Stretchtext is now dense: at its shortest, each paragraph or list item shows only its gist, one short clause.",
  section:
    "Stretchtext is now section: at its shortest, each section under a heading shows one line, its finding; inside it, each paragraph or list item shows only its gist.",
};

/** Characters of prose past which a reply needs stretches: more than three sentences or so. */
const LONG_REPLY = 800;

/** A fenced code block, closed by a fence of the same run. */
const FENCED_BLOCK = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;

/**
 * Whether a reply's text says the model has stopped writing stretches: long prose with no stretch
 * markup at all. Undefined for a short plain reply, which says nothing either way. Code is left
 * out of the length, since stretches never go there.
 */
export function isPlainReply(text: string): boolean | undefined {
  // Any stretch written, even one drawn open or never closed, means the model still writes them.
  if (text.includes("{{") && stretches(parse(text)).some(s => s.long !== undefined)) return false;
  return text.replace(FENCED_BLOCK, "").trim().length >= LONG_REPLY ? true : undefined;
}

/**
 * Sent while the last long reply had no stretches: deep in a session the guide alone stops carrying,
 * and one plain reply tends to be followed by more.
 */
export const PLAIN_REMINDER =
  "Stretchtext: your last long reply had no stretches. Use them in any reply longer than three sentences, status reports and summaries included.";

/** Pure prompt edits; the caller owns pending reads and consumes the mode-change notification. */
export function promptTransition(
  systemPrompt: string[],
  mode: Mode,
  switched: Mode | undefined,
  written: { id: string; short: string }[],
  opened: ReadonlySet<string>,
  lastPlain = false,
): { systemPrompt: string[] | undefined; content: string | undefined } {
  const others = systemPrompt.filter(part => !ALL_GUIDES.includes(part));
  if (mode === "off") {
    return {
      systemPrompt: others.length === systemPrompt.length ? undefined : others,
      content: switched === "off"
        ? "Stretchtext is now off: write plain replies, without {{short|long}} markup."
        : undefined,
    };
  }
  const guide = guideFor(mode);
  // A switch note already tells the model how to write from now on.
  const lead = switched === undefined ? (lastPlain ? PLAIN_REMINDER : undefined) : SWITCH_NOTE[mode];
  const unchanged = systemPrompt.includes(guide) && others.length === systemPrompt.length - 1;
  return {
    systemPrompt: unchanged ? undefined : [...others, guide],
    content: [lead, readNote(written, opened)].filter(text => text !== undefined).join(" ") || undefined,
  };
}
