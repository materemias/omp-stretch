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

/** A session entry, as far as `guideMissed` reads it. */
export type BranchEntry = {
  type?: string;
  customType?: string;
  attribution?: string;
  content?: unknown;
  message?: { role?: string; content?: unknown };
};

/**
 * Whether the model may never have got the guide: the conversation's first reply answered nothing
 * the user typed (a `/live` voice call starts one without `before_agent_start`), or `suspect` (a long
 * plain reply, or stretches just turned on), and it has neither written a stretch nor got the guide in
 * a note. Some providers, such as Meridian over the Claude SDK, keep the system prompt a conversation
 * started with, so a guide added to it later never reaches the model.
 */
export function guideMissed(branch: readonly BranchEntry[], noteType: string, suspect: boolean): boolean {
  let prompted = false;
  let replied = false;
  let missed = suspect;
  for (const { type, customType, attribution, content, message } of branch) {
    if (type === "custom_message" && customType === noteType) {
      if (typeof content === "string" && ALL_GUIDES.some(guide => content.includes(guide))) return false;
    } else if ((type === "message" && message?.role === "user") || (type === "custom_message" && attribution === "user")) {
      // A `/skill:` command is a custom message the user typed.
      prompted = true;
    } else if (type === "message" && message?.role === "assistant") {
      if (!replied && !prompted) missed = true;
      replied = true;
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as { type?: string; text?: string }[]) {
        if (block.type === "text" && block.text !== undefined && hasStretch(block.text)) return false;
      }
    }
  }
  return replied && missed;
}

const ALL_GUIDES = [guideFor("light"), guideFor("dense"), guideFor("section")];
const SWITCH_NOTE: Record<Level, string> = {
  light: "Stretchtext is now light: at its shortest, a sentence or two per paragraph or list item.",
  dense: "Stretchtext is now dense: at its shortest, each paragraph or list item shows only its gist, one short clause.",
  section:
    "Stretchtext is now section: at its shortest, each section under a heading shows one line, its finding; inside it, each paragraph or list item shows only its gist.",
};

/** The mode a note told the model to write in; undefined for a note that set none. */
export function notedMode(note: string): Mode | undefined {
  if (note.includes(guideFor("light"))) return "light";
  if (note.includes(guideFor("dense"))) return "dense";
  if (note.includes(guideFor("section"))) return "section";
  return /^Stretchtext is now (off|light|dense|section)\b/.exec(note)?.[1] as Mode | undefined;
}

/** Any stretch written, even one drawn open or never closed, means the model still writes them. */
const hasStretch = (text: string) => text.includes("{{") && stretches(parse(text)).some(s => s.long !== undefined);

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
  if (hasStretch(text)) return false;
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
  missed = false,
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
  // A switch note already tells the model how to write from now on; the guide itself tells it all.
  const lead = missed ? guide : switched === undefined ? (lastPlain ? PLAIN_REMINDER : undefined) : SWITCH_NOTE[mode];
  const unchanged = systemPrompt.includes(guide) && others.length === systemPrompt.length - 1;
  return {
    systemPrompt: unchanged ? undefined : [...others, guide],
    content: [lead, readNote(written, opened)].filter(text => text !== undefined).join(missed ? "\n\n" : " ") || undefined,
  };
}
