import type { FSWatcher } from "node:fs";
import { join } from "node:path";
import { clickRoot, type DeepenAnswer, type Mode, withAnswers } from "../stretch-core.ts";

export const CLICK_DIR = join(clickRoot(process.env), String(process.pid));
export const CLICKABLE = process.env.TERN_PANE !== undefined;

// omp's `nativeFeature`, to tell a Tern that routes link clicks back (its `links` feature) from omp
// drawing rows in a Tern pane (tmux, `TERN_TSP=0`); an internal module, so it may be missing.
const nativeFeature: ((name: string) => boolean) | undefined = await import("@oh-my-pi/pi-tui/host").then(
  module => (typeof module.nativeFeature === "function" ? module.nativeFeature : undefined),
  () => undefined,
);

/** A text block of one reply: `${message.timestamp}.${contentIndex}`, the index in the whole reply. */
export type BlockId = string;

export type Growth = { timestamp: number; block: BlockId; key: string; start: number; duration: number };

/**
 * State shared by every session of this process and by every import of this file: a reload imports
 * the file again, while the click watcher belongs to the process.
 */
type Shared = {
  /** Stretch keys drawn open, per block. */
  openKeys: Map<BlockId, Set<string>>;
  /** `${blockId}\0${key}` of every stretch the reader opened; what the next note reports. */
  seen: Set<string>;
  /**
   * The text of each block the text renderer drew, as written. Picks resolve against it, since a
   * block sealed at a tool call draws links before its reply ends, and its ids say which replies a
   * mode change redraws.
   */
  renderedBlocks: Map<BlockId, string>;
  /** Set once the exit hook that removes the click directory is registered. */
  exitHook?: boolean;
  growing?: Growth;
  /**
   * Set by `/stretch off|light|dense`; unset means `dense`. `off`: no guide, no read note, and
   * stretches already written are drawn open.
   */
  mode?: Mode;
  /** Whether omp lets the reader pick `cc-stretch:` links now (in Tern too, when it routes link clicks); set by the main TUI session. */
  linkClicks?: () => boolean;
  /** Draws a reply again through omp's text renderers (`ctx.ui.rerenderMessage`). */
  rerender?: (timestamp: number) => void;
  /** A reply is being drawn, outside Tern: what links it shows may have changed. */
  replyDrawn?: (timestamp: number) => void;
  /** Outside Tern: the footer's line on the ✦ presses running. */
  pressStatus?: (text: string | undefined) => void;
  /** While `redrawAll` runs: the replies drawn so far, by whichever redraw reached them. */
  drawnNow?: Set<number>;
  watcher?: FSWatcher;
  /** For tern-awui's tern-mobile extension: see `bridge` in clicks.ts. */
  bridge?: StretchBridge;
  /** ✦ answers per block, spliced into the block's text before it is parsed. */
  answers: Map<BlockId, DeepenAnswer[]>;
  /** Each ✦ press still waiting, by `${blockId}\0${key}`: when it started and the answer so far. */
  running: Map<string, { start: number; partial: string }>;
  /**
   * Answers the current session's next note must report: the model never saw them. Rebuilt from the
   * session on every start and switch, so they never reach another session and survive a restart.
   */
  deepened: { section: string; text: string }[];
  /** The main session's side turn, its entry writer and its toasts; unset outside the main TUI. */
  ask?: (promptText: string, onDelta: (delta: string) => void, signal: AbortSignal) => Promise<string>;
  save?: (entry: { block: BlockId; section: string } & DeepenAnswer) => void;
  warn?: (message: string) => void;
  /** Aborted when the main session or its branch changes: a press running then has nowhere to land. */
  presses?: AbortController;
  /** Adds stretches written after `message_end` (inside ✦ answers) to the next read note. */
  wrote?: (written: { id: string; short: string }[]) => void;
  /** This import's click reader: the watcher outlives a reload, the reader must not. */
  drain?: () => void;
  /** When this process may next look for a newer release (update.ts throttles GitHub to once a day). */
  nextUpdateCheck?: number;
};

/**
 * What another extension in this omp process may use (tern-awui's tern-mobile, so its phone view
 * shows and opens the same stretches): the open keys per block, and opening one as a click does.
 * The ✦ fields and `deepen` are additions to version 1: a reader that predates them ignores them.
 */
export type StretchBridge = {
  version: 1;
  state(): {
    off: boolean;
    open: Record<BlockId, string[]>;
    /** Whether a ✦ press can run in this session (the main Tern TUI, on an omp with side turns). */
    deepen: boolean;
    /** ✦ answers per block, in the order they were given; spliced in with `withAnswers`. */
    answers: Record<BlockId, DeepenAnswer[]>;
    /** Presses still running per block: the stretch, whole seconds waited, and the answer so far. */
    running: Record<BlockId, { key: string; seconds: number; partial: string }[]>;
  };
  setOpen(block: BlockId, key: string, open: boolean): void;
  /** Press ✦ on the stretch `key` of `block`, as a click in the pane does. */
  deepen(block: BlockId, key: string): void;
};
// A reload keeps the state an older import created: add whatever fields it predates.
const state = ((globalThis as Record<symbol, Partial<Shared> | undefined>)[Symbol.for("omp-stretch")] ??= {});
state.openKeys ??= new Map();
state.seen ??= new Set();
state.renderedBlocks ??= new Map();
state.answers ??= new Map();
state.running ??= new Map();
state.deepened ??= [];
delete (state as { produced?: unknown }).produced;
export const shared = state as Shared;
export const { openKeys, seen, renderedBlocks, answers, running } = shared;
export const modeOf = (): Mode => shared.mode ?? "dense";
/**
 * Whether picks of the `cc-stretch:` links the text renderer draws reach `link_activate`: omp lets
 * the reader pick them and, in a Tern pane, Tern routes their clicks back. Otherwise a Tern pane
 * takes clicks through the Tern plugin.
 */
export const pickable = () => shared.linkClicks?.() === true && (!CLICKABLE || nativeFeature?.("links") === true);
/** One block's text with its ✦ answers spliced in; cached per answer list, which a new answer replaces. */
const splicedCache = new WeakMap<readonly DeepenAnswer[], { text: string; out: string }>();
export function spliced(id: BlockId, text: string): string {
  const list = answers.get(id);
  if (list === undefined) return text;
  const hit = splicedCache.get(list);
  if (hit?.text === text) return hit.out;
  const out = withAnswers(text, list);
  splicedCache.set(list, { text, out });
  return out;
}

export function redraw(timestamp: number): void {
  // omp redraws the reply wherever it is drawn: the viewport, the scrollback, or the link browser.
  shared.rerender?.(timestamp);
}

/**
 * Redraw every reply on screen. In a plain terminal, redrawing one with rows in scrollback rebuilds
 * the whole scrollback, which draws the others: oldest first, and each is skipped once drawn.
 */
export function redrawAll(): void {
  const drawn = new Set<number>();
  shared.drawnNow = drawn;
  // A block id starts with its reply's timestamp: the text renderer records the replies it drew.
  const timestamps = new Set([...renderedBlocks.keys()].map(id => Number.parseInt(id, 10)));
  try {
    for (const timestamp of [...timestamps]) {
      if (!drawn.has(timestamp)) redraw(timestamp);
    }
  } finally {
    shared.drawnNow = undefined;
  }
}
