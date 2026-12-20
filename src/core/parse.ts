// A reply is markdown in which `{{short|long}}` marks a stretch: the reader sees `short`, and
// opening it puts `long` in its place. `long` may hold further stretches. Code spans and fences are
// copied as written, so braces in code never open a stretch.
import { bare, commonLengths, tokenize, wordsIn, wordsOf } from "./grow";

export type Segment = string | Stretch;

export type Stretch = {
  /** Short form plus parents' (`cache › key`); repeated sibling short forms take `~2`, `~3`. */
  key: string;
  short: string;
  /** Undefined when no `|` was written: then there is nothing to open. */
  long: Segment[] | undefined;
  /** False when the closing braces never arrived (aborted reply). */
  isClosed: boolean;
  /** Offset of the closing `}}` in the parsed text, when closed: where a deepen answer goes in. */
  end?: number;
  /** Offset just past the `{{` of a sentence written without its `|` (`isBareLong`), where the `|` belongs. */
  bare?: number;
};

/** `lead`: the words before a wordless short form that it took on, and the short form as written. */
type Frame = { stretch: Stretch; siblings: Set<string>; start: number; lead?: { text: string; short: string } };

export const KEY_SEPARATOR = " › ";

export function isOpenable(stretch: Stretch): boolean {
  return stretch.isClosed && stretch.long !== undefined;
}

/** Openable with a one-line short form that shows something to press: the only stretches the reader can open. */
export function isLinkable(stretch: Stretch): stretch is Stretch & { long: Segment[] } {
  return isOpenable(stretch) && !stretch.short.includes("\n") && !isWordless(stretch.short);
}

/** A short form of sentence punctuation or nothing (`.`, ``) is too small to press: it takes on the words before it. */
function isWordless(short: string): boolean {
  return /^[ \t.!?,;:…]*$/.test(short);
}

/**
 * A no-pipe stretch holding a sentence (`Done. {{It took a minute.}}`) is a long form whose short form was
 * left out, not a placeholder: three or more words, starting on a word, an opening bracket or quote, and
 * ending a sentence. `{{name}}`, `{{ user.name }}` and `{{#if done}}` stay placeholders.
 */
function isBareLong(text: string): boolean {
  return /^[\p{L}\p{N}("'“‘*_`]/u.test(text) && /[.!?…][)"'”’*_]*$/.test(text) && text.split(/\s+/).length >= 3;
}

/**
 * Where the code span opening at `i` ends: past the next run of exactly as many backticks. Without
 * one the backticks are literal text, so the span ends right after them.
 */
export function codeSpanEnd(text: string, i: number): number {
  const run = /^`+/.exec(text.slice(i))?.[0] ?? "`";
  const closing = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
  closing.lastIndex = i + run.length;
  const match = closing.exec(text);
  return match === null ? i + run.length : match.index + run.length;
}

export function parse(text: string): Segment[] {
  const root: Segment[] = [];
  const stack: Frame[] = [];
  const rootSiblings = new Set<string>();

  const write = (chunk: string) => {
    const frame = stack.at(-1);
    if (frame && frame.stretch.long === undefined) {
      frame.stretch.short += chunk;
      return;
    }
    const segments = frame?.stretch.long ?? root;
    const last = segments.at(-1);
    if (typeof last === "string") segments[segments.length - 1] = last + chunk;
    else segments.push(chunk);
  };

  let i = 0;
  while (i < text.length) {
    const frame = stack.at(-1);
    const isInShort = frame !== undefined && frame.stretch.long === undefined;

    const isInLong = frame !== undefined && frame.stretch.long !== undefined;
    const fenceStop = i === 0 || text[i - 1] === "\n" ? fenceEnd(text, i, isInLong) : undefined;
    if (fenceStop !== undefined) {
      write(text.slice(i, fenceStop));
      i = fenceStop;
      continue;
    }
    if (text[i] === "`") {
      const stop = codeSpanEnd(text, i);
      write(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (text.startsWith("{{", i) && !isInShort) {
      const stretch: Stretch = { key: "", short: "", long: undefined, isClosed: false };
      (frame?.stretch.long ?? root).push(stretch);
      stack.push({ stretch, siblings: new Set(), start: i + 2 });
      i += 2;
      continue;
    }
    if (isInShort && text[i] === "|") {
      openLong(frame, stack.at(-2), root, rootSiblings);
      i += 1;
      continue;
    }
    if (frame && text.startsWith("}}", i)) {
      if (isInShort && isBareLong(frame.stretch.short)) {
        const written = frame.stretch.short;
        frame.stretch.short = "";
        openLong(frame, stack.at(-2), root, rootSiblings);
        frame.stretch.long!.push(written);
        frame.stretch.bare = frame.start;
      }
      const { stretch, lead } = frame;
      stack.pop();
      i += 2;
      // An empty long form has nothing to open: its short form is plain text, and its key is free again.
      if (stretch.long?.every(part => typeof part === "string" && part.trim() === "")) {
        const parent = stack.at(-1);
        (parent?.stretch.long ?? root).pop();
        (parent?.siblings ?? rootSiblings).delete(parent ? stretch.key.slice(parent.stretch.key.length + KEY_SEPARATOR.length) : stretch.key);
        write(lead === undefined ? stretch.short : lead.text + lead.short);
        continue;
      }
      stretch.isClosed = true;
      stretch.end = i - 2;
      // A wordless stretch drawn open after words on its line: a long form starting a block goes below them.
      const container = stack.at(-1)?.stretch.long ?? root;
      const before = container.at(-2);
      const first = stretch.long?.[0];
      if (lead === undefined && isWordless(stretch.short) && typeof before === "string" && typeof first === "string" &&
        before.slice(before.lastIndexOf("\n") + 1).trim() !== "" && BLOCK_START.test(first.trimStart())) {
        container[container.length - 2] = before.trimEnd();
        stretch.long![0] = `\n\n${first.trimStart()}`;
      }
      if (lead !== undefined) prependLead(stretch.long!, lead.text);
      // A multi-line short form is never shown (only linkable stretches are), so its long form stands alone.
      if (stretch.long !== undefined && !stretch.short.includes("\n")) keepShort(stretch.short, stretch.long);
      continue;
    }
    write(text[i] ?? "");
    i += 1;
  }
  // A reply cut off inside a stretch: its long form is drawn open, so it needs its borrowed words too.
  for (const { stretch, lead } of stack) if (lead !== undefined && stretch.long !== undefined) prependLead(stretch.long, lead.text);
  return root;
}

/** The `|` of `frame`'s stretch: its short form is complete, so it gets its key and starts its long form. */
function openLong(frame: Frame, parent: Frame | undefined, root: Segment[], rootSiblings: Set<string>): void {
  const container = parent?.stretch.long ?? root;
  const written = frame.stretch.short;
  const lead = isWordless(written) ? takeLeadIn(container, frame.stretch) : undefined;
  if (lead === undefined) dropRepeat(container, written, parent === undefined);
  else frame.lead = { text: lead, short: written };
  frame.stretch.key = keyOf(frame.stretch.short, parent, rootSiblings);
  frame.stretch.long = [];
}

/**
 * The gist written twice, once before its stretch and once as its short form (`**Gist.** {{Gist.|…}}`),
 * shows twice: the copy in front goes. Only a copy that starts its line (after any list, quote or
 * heading mark) or a sentence counts, so `a stale cache {{cache|…}}` keeps its words. Where that
 * line starts outside `before` (after another stretch, or in a parent's long form) nothing goes, and
 * neither does a copy holding a backtick, which may end a code span, or an emphasis mark it doesn't
 * close, as in `**Gist. {{Gist.|…}}**`.
 */
function dropRepeat(segments: Segment[], short: string, isRoot: boolean): void {
  const before = segments.at(-2);
  if (typeof before !== "string") return;
  const want = wordsOf(short);
  if (want.length === 0) return;
  const lineStart = before.lastIndexOf("\n") + 1;
  if (lineStart === 0 && !(isRoot && segments.length === 2)) return;
  const words = [...before.slice(lineStart).matchAll(/\S+/g)];
  let left = want.length;
  let k = words.length - 1;
  for (; k >= 0 && left > 0; k--) {
    const word = bare(words[k]![0]);
    if (word === "") continue;
    if (word !== want[left - 1]) return;
    left--;
  }
  if (left > 0) return;
  const cut = lineStart + words[k + 1]!.index!;
  if (before.includes("`", cut)) return;
  const unpaired = before.slice(cut).replace(/(\*\*|__|~~|\*|_)(?=\S)(.*?\S)\1/g, "$2");
  if (/[*~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u.test(unpaired)) return;
  const lead = before.slice(lineStart, cut).trim();
  if (lead !== "" && !/^([-*+>]|\d+[.)]|#+)$/.test(lead) && !/[.!?:;]$/.test(lead)) return;
  segments[segments.length - 2] = before.slice(0, cut);
}

/**
 * A wordless short form (`ago{{.|…}}`, `Done. {{|…}}`) takes on the words before it, back to the start
 * of their sentence on that line: they leave `segments` and become its short form, so they open it
 * and name it in the read note; `prependLead` puts them back at the start of its long form once it
 * closes. The last word before it is taken even when it ends a sentence, since a stretch after
 * `Done. ` extends that sentence, and then the short form's own punctuation is not added again.
 * Words holding code, links, markup brackets or a table pipe stop the walk, as does a list, quote or
 * heading mark; an emphasis mark left unpaired, or no letter or digit taken, refuses the lead-in, and
 * the stretch is drawn open, as it is after a word ending in a colon: a label hiding what it
 * introduces. Returns the words taken, with the space after them, or undefined.
 */
function takeLeadIn(segments: Segment[], stretch: Stretch): string | undefined {
  const before = segments.at(-2);
  if (typeof before !== "string") return undefined;
  const lineStart = before.lastIndexOf("\n") + 1;
  const words = [...before.slice(lineStart).matchAll(/\S+/g)];
  // A last word ending in a colon (`**Not committed:** {{the edits…}}`) is a label: as a short form it would hide what it introduces.
  if (/:[*_]*$/.test(words.at(-1)?.[0] ?? "")) return undefined;
  const endsSentence = (word: string) => /[.!?:;][*_~)"'”’]*$/.test(word);
  let k = words.length - 1;
  for (; k >= 0; k--) {
    const word = words[k]![0];
    if (/[`[\]<>|]/.test(word) || /^([-*+>]|\d+[.)]|#+)$/.test(word)) break;
    if (k < words.length - 1 && endsSentence(word)) break;
  }
  // The lead-in starts on a word, so a comma or dash in front of it stays where it was.
  let start = k + 1;
  while (start < words.length && !/[\p{L}\p{N}]/u.test(words[start]![0])) start++;
  if (start === words.length) return undefined;
  const cut = lineStart + words[start]!.index!;
  const lead = before.slice(cut);
  const unpaired = lead.replace(/(\*\*|__|~~|\*|_)(?=\S)(.*?\S)\1/g, "$2");
  if (/\*|~~|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u.test(unpaired)) return undefined;
  const taken = lead.trimEnd();
  segments[segments.length - 2] = before.slice(0, cut);
  stretch.short = endsSentence(taken) ? taken : `${taken}${stretch.short.trim()}`;
  return lead;
}

/** Borrowed words go back in front of the long form; one that starts a block (list, quote, fence) goes below them. */
function prependLead(long: Segment[], lead: string): void {
  const first = long[0];
  if (typeof first !== "string") long.unshift(lead);
  else long[0] = BLOCK_START.test(first.trimStart()) ? `${lead.trimEnd()}\n\n${first.trimStart()}` : `${lead}${first}`;
}

/** A long form that starts a block (list, quote, heading, fence) goes below a prepended short form, not after it on its line. */
const BLOCK_START = /^(?:[-*+>][ \t]|\d+[.)][ \t]|#{1,6}[ \t]|`{3,}|~{3,})/;

/**
 * A long form that drops the short form's idea, carrying fewer than half its words in order, starts
 * with the short form, so opening it adds to what the reader saw instead of replacing it.
 */
function keepShort(short: string, long: Segment[]): void {
  const want = wordsOf(short);
  if (want.length === 0) return;
  const have = wordsIn(tokenize(long)).map(entry => entry.word);
  if (2 * commonLengths(want, have)[0]![0]! >= want.length) return;
  const first = long[0];
  if (typeof first !== "string") {
    long.unshift(first === undefined ? short.trim() : `${short.trim()} `);
    return;
  }
  const gap = /^\s/.test(first) ? "" : BLOCK_START.test(first) ? "\n\n" : " ";
  long[0] = `${short.trim()}${gap}${first}`;
}

/**
 * The short form plus its parents' keys. A repeated sibling takes the first free `~2`, `~3`, so a
 * written `a~2` never shares a key, and the separator is replaced in names so a prefix is always a parent.
 */
function keyOf(short: string, parent: Frame | undefined, rootSiblings: Set<string>): string {
  const name = short.trim().replaceAll(KEY_SEPARATOR, " > ");
  const siblings = parent?.siblings ?? rootSiblings;
  let own = name;
  for (let n = 2; siblings.has(own); n++) own = `${name}~${n}`;
  siblings.add(own);
  return parent ? `${parent.stretch.key}${KEY_SEPARATOR}${own}` : own;
}

/**
 * Where a fenced code block opening at `start` ends: past its closing line, or, inside a long form
 * (`isInLong`), where the braces after its closing fence begin (```}}), so they close the stretches
 * around the block. Undefined when no fence opens there.
 */
function fenceEnd(text: string, start: number, isInLong: boolean): number | undefined {
  const lineEnd = (from: number) => {
    const end = text.indexOf("\n", from);
    return end === -1 ? text.length : end;
  };
  const opening = /^[ \t]*(`{3,}|~{3,})/.exec(text.slice(start, lineEnd(start)))?.[1];
  if (opening === undefined) return undefined;
  const closes = (line: string) => {
    const trimmed = line.trim();
    return trimmed.startsWith(opening) && trimmed === opening.charAt(0).repeat(trimmed.length);
  };
  for (let at = lineEnd(start) + 1; at < text.length; at = lineEnd(at) + 1) {
    const line = text.slice(at, lineEnd(at));
    if (closes(line)) return Math.min(lineEnd(at) + 1, text.length);
    if (!isInLong) continue;
    // The braces may follow the fence after spaces, and the text after them goes on outside the code.
    const braces = line.indexOf("}}");
    if (braces !== -1 && closes(line.slice(0, braces))) return at + braces;
  }
  return text.length;
}

/** Every stretch, outermost first, in the order the reply writes them. */
export function stretches(segments: Segment[]): Stretch[] {
  return segments.flatMap(segment =>
    typeof segment === "string" ? [] : [segment, ...stretches(segment.long ?? [])],
  );
}

/** The reply with every stretch drawn as its long form. */
export function writeOpen(parts: Segment[]): string {
  return parts.map(part => {
    if (typeof part === "string") return part;
    return part.long === undefined ? literalPlaceholder(part) : endLine(writeOpen(part.long));
  }).join("");
}

/**
 * A reply still streaming: stretches show their short forms, while completed no-pipe placeholders
 * stay literal. Neither incomplete markup nor half-written long forms show; links wait until final.
 */
export function streamingView(parts: Segment[]): string {
  return parts.map(part => {
    if (typeof part === "string") return part;
    return part.long === undefined && part.isClosed ? literalPlaceholder(part) : part.short;
  }).join("");
}

/** A long form that closed on its code fence's line (```}}) gets a line break, so text after it is not on the fence line. */
export function endLine(text: string): string {
  return /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(text.slice(text.lastIndexOf("\n") + 1)) ? `${text}\n` : text;
}

export function literalPlaceholder(part: Stretch): string {
  return `{{${part.short}${part.isClosed ? "}}" : ""}`;
}

/**
 * A GFM table's delimiter row, such as `--- | :---:` or `| --- |`: leading and trailing pipes
 * optional, inside a blockquote too.
 */
const TABLE_DELIMITER = /^[ \t]*(>[ \t]*)*(?=[^\n]*\|)\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/**
 * Whether `text` ends in a code fence or a table, which inline text after it would join or break.
 * A table runs to the next blank line or block, so it is a delimiter row in the last paragraph with
 * no code fence after it; one inside a fenced block is code.
 */
export function endsInBlock(text: string): boolean {
  const trimmed = text.trimEnd();
  if (/^[ \t]*(`{3,}|~{3,}|\|)/.test(trimmed.slice(trimmed.lastIndexOf("\n") + 1))) return true;
  let fence: string | undefined;
  let table = false;
  for (const line of (trimmed.split(/\n[ \t]*\n/).pop() ?? "").split("\n")) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined && (fence === undefined || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence === undefined ? marker : undefined;
      table = false;
    } else if (fence === undefined && TABLE_DELIMITER.test(line)) table = true;
  }
  return table;
}
