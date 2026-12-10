// In-chat view: each closed stretch is a markdown link, each open one its long form then a « link.
import { canDeepen, DEEPEN, LEADING_DEEPEN } from "./deepen";
import { grow } from "./grow";
import {
  codeSpanEnd,
  endLine,
  endsInBlock,
  isLinkable,
  literalPlaceholder,
  parse,
  type Segment,
  streamingView,
  stretches,
} from "./parse";

export type LinkOp = "open" | "close" | "deepen";

/** The link scheme stretch links use in a plain terminal, where omp routes their picks to this extension. */
export const LINK_SCHEME = "cc-stretch";

/** One stretch link picked: the op, the reply's timestamp, the block's index in it, and the stretch's index. */
export type Click = { op: LinkOp; timestamp: number; blockIndex: number; index: number };

/**
 * The click a stretch link's path holds, `op/timestamp/block/index`; undefined for anything else. The
 * model can write such a link too, so the path is parsed strictly.
 */
export function parseClick(path: string): Click | undefined {
  const match = /^(open|close|deepen)\/(\d{1,16})\/(\d{1,6})\/(\d{1,6})$/.exec(path);
  if (!match) return undefined;
  return { op: match[1] as LinkOp, timestamp: Number(match[2]), blockIndex: Number(match[3]), index: Number(match[4]) };
}

/**
 * The folder Tern drops stretch clicks into, one subfolder per omp process. tern-plugin/window.luau and
 * host.luau build the same path from the same variables: any difference silently drops clicks. The
 * fallbacks are absolute wherever omp normally runs: `LOCALAPPDATA` is always set on Windows and
 * practically never elsewhere, where `/tmp` gets one folder per user, so one user's 0700 folder never
 * locks out another. (A root-relative `/tmp` on Windows would resolve against each process's current drive.)
 */
export function clickRoot(env: Record<string, string | undefined>): string {
  if (env.XDG_RUNTIME_DIR) return `${env.XDG_RUNTIME_DIR}/omp-stretch`;
  if (env.LOCALAPPDATA) return `${env.LOCALAPPDATA}/omp-stretch`;
  return `/tmp/omp-stretch-${env.USER ?? ""}`;
}

export type LinkView = {
  href: (op: LinkOp, index: number) => string;
  isOpen: (key: string) => boolean;
  /** A stretch drawn part-way open, by key: an index would move when a ✦ answer is spliced in before it. */
  growing?: { key: string; progress: number };
  /** Draws the deepen control (✦) after each open innermost stretch; absent when deepening is unavailable. */
  deepen?: { progress: (key: string) => DeepenProgress | undefined };
};

/** Markdown for one text block. Link indexes point into `stretches(parts)`. */
export function linkedMarkdown(parts: Segment[], view: LinkView): string {
  const all = stretches(parts);
  /** Every « drawn so far: a stretch whose text already ends in one shares it instead of adding its own. */
  const closers: string[] = [];
  const draw = (segments: Segment[]): string => segments.map(drawOne).join("");
  const drawOne = (part: Segment): string => {
    if (typeof part === "string") return part;
    // Not openable (multi-line short form, or cut off by an abort): drawn open, so nothing hides.
    if (!isLinkable(part)) {
      if (part.long === undefined) return literalPlaceholder(part);
      return part.long.length === 0 ? part.short : endLine(draw(part.long));
    }
    const index = all.indexOf(part);
    if (!view.isOpen(part.key)) return `[${labelOf(part.short)}](${view.href("open", index)})`;
    const isGrowing = view.growing?.key === part.key;
    const body = isGrowing ? grow(part.short, part.long, view.growing!.progress, drawOne) : draw(part.long);
    const trailing = /\s*$/.exec(body)?.[0] ?? "";
    // ✦ waits until the stretch has grown open, and until everything inside it is open: a press quotes
    // the whole long form. A stretch ending where an inner one does shares that one's ✦ « below.
    const isGrown = (key: string) => view.isOpen(key) && view.growing?.key !== key;
    const isLeaf = view.deepen !== undefined && !isGrowing && canDeepen(part, isGrown);
    const press = isLeaf ? view.deepen!.progress(part.key) : undefined;
    const streamed = press === undefined ? "" : press.partial.trim().replace(LEADING_DEEPEN, "");
    const text = arriving(body.slice(0, body.length - trailing.length), streamed);
    // Stretches ending on the same word share the innermost «: each click closes one level and the
    // next « takes its place, instead of a row of closers stacking up.
    if (closers.some(c => text.endsWith(c))) return `${text}${trailing}`;
    // After a closing code fence or a table row, an inline « would break the block: give it a paragraph.
    const gap = endsInBlock(text) ? "\n\n" : " ";
    const close = `[«](${view.href("close", index)})`;
    closers.push(close);
    // ✦ stands before the «: "more here", then the way back.
    const control = !isLeaf ? "" : press ? `${waiting(press.elapsedMs, streamed)} ` : `[${DEEPEN}](${view.href("deepen", index)}) `;
    return `${text}${gap}${control}${close}${trailing}`;
  };
  return draw(parts);
}

/** A ✦ press still running: how long it has run and the answer streamed so far. */
export type DeepenProgress = { elapsedMs: number; partial: string };

const TWINKLE = ["✧", "✦", "✶", "✷", "✸", "✷", "✶", "✦"];
/**
 * How often a running press redraws: once a second, with the seconds count. Each redraw replaces
 * the reply's links, and a click whose press and release straddle one is lost.
 */
export const TWINKLE_MS = 1000;

/** The running control: a twinkling star, with the seconds waited until the first words arrive. */
function waiting(elapsedMs: number, streamed: string): string {
  const glyph = TWINKLE[Math.floor(elapsedMs / TWINKLE_MS) % TWINKLE.length]!;
  return streamed === "" ? `${glyph} ${Math.floor(elapsedMs / 1000)}s` : glyph;
}

/** `section` with the answer streamed so far after it, where the finished answer will stand. */
function arriving(section: string, streamed: string): string {
  const shown = streamed === "" ? "" : streamingView(parse(streamed)).trimEnd();
  if (shown === "") return section;
  return `${section}${endsInBlock(section) ? "\n\n" : " "}${DEEPEN} ${shown}`;
}

/**
 * A short form as link text: outside code spans, a markdown link inside it becomes `text (target)`
 * and brackets and backslashes are escaped. Code spans are kept as written, where an escape would show.
 */
function labelOf(short: string): string {
  const plain = (text: string) =>
    text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)").replace(/([[\]\\])/g, "\\$1");
  let label = "";
  let from = 0;
  for (let at = short.indexOf("`"); at !== -1; at = short.indexOf("`", from)) {
    const stop = codeSpanEnd(short, at);
    label += plain(short.slice(from, at)) + short.slice(at, stop);
    from = stop;
  }
  return label + plain(short.slice(from));
}
