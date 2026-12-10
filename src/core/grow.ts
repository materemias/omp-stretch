// Growth: the short form's words are anchors that never move; new words arrive around them. A markdown
// link arrives whole: part of one is drawn as its markup.
import type { Segment, Stretch } from "./parse";

type Token =
  | { kind: "word" | "space"; text: string }
  | { kind: "link"; text: string; label: string }
  | { kind: "nested"; stretch: Stretch };

/**
 * A markdown link or image: a label, then a target with no space in it, which may hold balanced parentheses
 * (`wiki/A_(b)`) and be followed by a quoted or parenthesized title. A target that is neither still matches as
 * `NARROW_LINK` does.
 */
const LINK =
  /!?\[([^\]\n]+)\]\((?:(?:[^()\s]|\([^()\s]*\))+(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?|[^)\s]+)\)/g;
/** The link a match touching inline code is held to, so growth inside code stays as it was before `LINK` widened. */
const NARROW_LINK = /!?\[([^\]\n]+)\]\([^)\s]+\)/y;
/** An inline code span: a run of backticks, then text, then a run of the same length. */
const CODE_SPAN = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

/** The links in `text`, each matched as `NARROW_LINK` where it touches inline code, as `LINK` elsewhere. */
function linksIn(text: string): RegExpExecArray[] {
  const code = [...text.matchAll(CODE_SPAN)].map(span => [span.index, span.index + span[0].length] as const);
  const links: RegExpExecArray[] = [];
  const wide = new RegExp(LINK);
  for (let link = wide.exec(text); link; link = wide.exec(text)) {
    const { index } = link;
    const end = index + link[0].length;
    if (code.some(([from, to]) => index < to && end > from)) {
      NARROW_LINK.lastIndex = index;
      const narrow = NARROW_LINK.exec(text);
      if (!narrow) {
        wide.lastIndex = index + 1;
        continue;
      }
      link = narrow;
    }
    links.push(link);
    wide.lastIndex = link.index + link[0].length;
  }
  return links;
}

type Atom = string | Stretch;
type Side = "before" | "between" | "after";

/**
 * The long form at `progress`: 0 shows the short form, 1 the long form. `draw` writes a nested
 * stretch. Between two of the words both forms share, the short form's own text there stands until
 * the first word the long form adds there arrives, so a growth starts from the short form even where
 * the long form dropped or reworded some of its words. A shared word keeps the short form's spelling
 * (`Index` for `index`, `orders.` for `orders`) until a word arrives on either side of it, or the growth ends.
 */
export function grow(short: string, long: Segment[], progress: number, draw: (nested: Stretch) => string): string {
  const shortTokens = tokenize([short]);
  // A call on a name the short form holds as a word (`orders` for `orders(id)`) splits, so the name anchors
  // and the arguments grow after it; a call the short form holds whole anchors whole.
  const names = new Set(shortTokens.flatMap(token => (token.kind === "word" && !CALL.test(token.text) ? [bare(token.text)] : [])));
  const tokens = tokenize(long).flatMap((token): Token[] => {
    const call = token.kind === "word" ? CALL.exec(token.text) : null;
    return call && names.has(bare(call[1]!)) ? [{ kind: "word", text: call[1]! }, { kind: "word", text: call[2]! }] : [token];
  });
  const { anchors, matched } = anchorsOf(shortTokens, tokens);
  const shown = (atoms: Atom[]) => atoms.map(atom => (typeof atom === "string" ? atom : draw(atom))).join("");

  /** Drawn text, and anchors still undecided between their short and long spelling. */
  const out: (string | { short: string; long: string; grown: boolean })[] = [];
  let run: Atom[] = [];
  let hasAnchorBefore = false;
  let shortAt = 0;
  /** Draws the gap before the next anchor; true when a word the long form adds shows there. */
  const flush = (hasAnchorAfter: boolean, shortTo: number): boolean => {
    const left = shortTokens.slice(shortAt, shortTo).map(token => (token.kind === "nested" ? token.stretch.short : token.text)).join("");
    const side: Side = !hasAnchorBefore ? (hasAnchorAfter ? "before" : "after") : hasAnchorAfter ? "between" : "after";
    const shows = reveal(run, side, progress);
    const hasWords = (atoms: Atom[]) => atoms.some(atom => !isSpaceAtom(atom));
    // A gap the long form adds no words to drops the short form's text there halfway through.
    const keepsLeft = left.trim() !== "" && (hasWords(run) ? !hasWords(shows) : progress < 0.5);
    out.push(keepsLeft ? left : shown(shows));
    run = [];
    const grown = !keepsLeft && hasWords(shows);
    const previous = out.at(-2);
    if (grown && typeof previous === "object") previous.grown = true;
    return grown;
  };

  tokens.forEach((token, i) => {
    if (anchors.has(i) && token.kind !== "space") {
      const span = matched.get(i);
      const last = out.at(-1);
      // Punctuation right after a word still in its short spelling, as `()` after `run`, waits with it.
      if (!span && token.kind === "word" && run.length === 0 && typeof last === "object") {
        last.long += token.text;
        return;
      }
      const grown = flush(true, span?.[0] ?? shortAt);
      if (span) shortAt = Math.max(shortAt, span[1] + 1);
      const own = span && shortTokens[span[0]];
      // A word with a code or emphasis mark at its edge keeps it, so a pair split across two words stays paired.
      if (token.kind === "word" && own?.kind === "word" && bare(own.text) === bare(token.text) && !MARKED.test(own.text) && !MARKED.test(token.text)) {
        out.push({ short: own.text, long: token.text, grown });
      } else out.push(token.kind === "nested" ? draw(token.stretch) : token.text);
      hasAnchorBefore = true;
      return;
    }
    run.push(token.kind === "nested" ? token.stretch : token.text);
  });
  flush(false, shortTokens.length);
  // A long form that adds no words beside a respelled one still ends in its own spelling.
  return out.map(piece => (typeof piece === "string" ? piece : piece.grown || progress >= 1 ? piece.long : piece.short)).join("");
}

/** How many words and nested stretches a growth adds, to pace it. */
export function lengthOf(long: Segment[]): number {
  return tokenize(long).filter(token => token.kind !== "space").length;
}

const isSpaceAtom = (atom: Atom | undefined) => typeof atom === "string" && /^\s+$/.test(atom);

function reveal(run: Atom[], side: Side, progress: number): Atom[] {
  if (side === "between" && run.length > 1 && isSpaceAtom(run[0]) && isSpaceAtom(run.at(-1))) {
    const middle = reveal(run.slice(1, -1), side, progress);
    return middle.length === 0 ? [run[0] ?? " "] : [run[0] ?? " ", ...middle, run.at(-1) ?? " "];
  }
  if (side === "between" && isSpaceAtom(run[0])) return [run[0] ?? " ", ...reveal(run.slice(1), side, progress)];
  // A call's arguments glued to its name, `orders(id) now`: the space before the next anchor stays from the start.
  if (side === "between" && isSpaceAtom(run.at(-1))) return [...reveal(run.slice(0, -1), side, progress), run.at(-1) ?? " "];
  const count = Math.round(run.length * Math.min(1, Math.max(0, progress)));
  if (side === "after") return run.slice(0, count);
  if (side === "before") return run.slice(run.length - count);
  const left = run.slice(0, Math.ceil(count / 2));
  const right = run.slice(run.length - Math.floor(count / 2));
  if (left.length + right.length === run.length) return [...left, ...right];
  if (isSpaceAtom(left.at(-1)) && isSpaceAtom(right[0])) return [...left, ...right.slice(1)];
  if (!isSpaceAtom(left.at(-1)) && !isSpaceAtom(right[0]) && left.length > 0 && right.length > 0) {
    return [...left, " ", ...right];
  }
  return [...left, ...right];
}

/** A call or index on an identifier, `orders(id)` or `rows[0]`: the identifier, then the rest. */
const CALL = /^([\p{L}\p{N}_.]*[\p{L}\p{N}_])([([][\s\S]*)$/u;
/** A code or emphasis mark at a word's edge, past its punctuation: `` `git ``, `cache**.`; not `created_at`. */
const MARKED = /^[^\p{L}\p{N}]*[`*_~]|[`*_~][^\p{L}\p{N}]*$/u;

export function tokenize(long: Segment[]): Token[] {
  const plain = (text: string): Token[] =>
    text
      .split(/(\s+)/)
      .filter(piece => piece !== "")
      .map(piece => ({ kind: /^\s+$/.test(piece) ? "space" : "word", text: piece }));
  return long.flatMap((part): Token[] => {
    if (typeof part !== "string") return [{ kind: "nested", stretch: part }];
    const tokens: Token[] = [];
    let at = 0;
    for (const link of linksIn(part)) {
      tokens.push(...plain(part.slice(at, link.index)), { kind: "link", text: link[0], label: link[1] ?? "" });
      at = link.index + link[0].length;
    }
    return [...tokens, ...plain(part.slice(at))];
  });
}

/** The short form's words, bare; a link in it reads as its label, as the reader reads it. */
export const wordsOf = (short: string) => wordsIn(tokenize([short])).map(entry => entry.word);

/** The long form's words, bare, each with the token carrying it (a nested stretch carries its short form's, a link its label's). */
export function wordsIn(tokens: Token[]): { token: number; word: string }[] {
  const have: { token: number; word: string }[] = [];
  tokens.forEach((token, i) => {
    const words =
      token.kind === "word"
        ? [token.text]
        : token.kind === "link"
          ? token.label.split(/\s+/)
          : token.kind === "nested"
            ? token.stretch.short.split(/\s+/)
            : [];
    for (const word of words.map(bare).filter(w => w !== "")) have.push({ token: i, word });
  });
  return have;
}

/** `[i][j]`: longest common subsequence of `want` from `i` and `have` from `j`. */
export function commonLengths(want: string[], have: string[]): number[][] {
  const lengths = Array.from({ length: want.length + 1 }, () => new Array<number>(have.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i--) {
    for (let j = have.length - 1; j >= 0; j--) {
      const row = lengths[i]!;
      const below = lengths[i + 1]!;
      row[j] = holds(have[j], want[i]) ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
    }
  }
  return lengths;
}

/**
 * Token indexes of the long form carrying the short form's words, in order (longest common
 * subsequence), and for each the first and last short-form token whose words it carries. Among
 * equally long matches the one keeping most of the short form's neighbours side by side wins, so in
 * `A run of run() hangs.` the short form `run() hangs.` anchors on the second `run`.
 */
function anchorsOf(shortTokens: Token[], tokens: Token[]): { anchors: Set<number>; matched: Map<number, [number, number]> } {
  const want = wordsIn(shortTokens);
  const have = wordsIn(tokens);
  const n = want.length;
  const m = have.length;
  // Score: matched words first, then matched neighbours (fewer than `per`, so they only break ties).
  const per = n + 1;
  const table = () => Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  // free[i][j]: best from want i and have j; after[i][j]: the same right after want i-1 matched have j-1.
  const free = table();
  const after = table();
  const fits = (i: number, j: number) => holds(have[j]!.word, want[i]!.word);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const next = after[i + 1]![j + 1]!;
      const best = Math.max(free[i + 1]![j]!, free[i]![j + 1]!, fits(i, j) ? per + next : -1);
      free[i]![j] = best;
      after[i]![j] = fits(i, j) ? Math.max(best, per + 1 + next) : best;
    }
  }
  const anchors = new Set<number>();
  const matched = new Map<number, [number, number]>();
  for (let i = 0, j = 0, adjacent = false; i < n && j < m; ) {
    const score = (adjacent ? after : free)[i]![j]!;
    if (fits(i, j) && score === per + (adjacent ? 1 : 0) + after[i + 1]![j + 1]!) {
      const token = have[j]!.token;
      const from = want[i]!.token;
      anchors.add(token);
      matched.set(token, [matched.get(token)?.[0] ?? from, from]);
      i++;
      j++;
      adjacent = true;
    } else {
      if (free[i + 1]![j]! === score) i++;
      else j++;
      adjacent = false;
    }
  }
  // Punctuation standing on its own right after an anchor belongs to that anchor.
  let last = -1;
  tokens.forEach((token, i) => {
    if (token.kind === "space") return;
    if (token.kind === "word" && bare(token.text) === "" && anchors.has(last)) anchors.add(i);
    last = i;
  });
  return { anchors, matched };
}

/** A word without surrounding punctuation or markdown marks, lowercased, so `cache.` meets `**cache**`. */
export function bare(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
}

/**
 * Whether a long-form word holds a short-form word: it is that word, or a path ending in it, as when a
 * file's name grows into where the file is. A URL's last part is not what the reader read.
 */
function holds(have = "", want = ""): boolean {
  return have === want || (have.endsWith(want) && have[have.length - want.length - 1] === "/" && !have.includes("://"));
}
