// Stretchtext replies for omp, after pro-vi/cc-stretch (MIT): the model writes `{{short|long}}`, the
// chat shows each short form as a link, and picking it grows it in place. The session keeps the
// model's markup as written.
//
// In Tern, clicks reach omp through the `omp-stretch` Tern plugin (tern-plugin/), which claims links
// to cc-stretch.invalid and drops each as a file in this process's click directory. omp's assistant
// text renderer draws those links; in a plain terminal it draws `cc-stretch:` links that omp lets the
// reader pick by hint tag or click and hands to `link_activate`. Where no pick can land, stretches
// are drawn open and the model is not asked to write them.
import {
  type FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { type ExtensionAPI, type ExtensionContext, settings as ompSettings } from "@oh-my-pi/pi-coding-agent";
import {
  canDeepen,
  clickRoot,
  type DeepenAnswer,
  deepenNote,
  deepenPrompt,
  DEEPEN,
  DEEPEN_REPORTED,
  spliceAnswer,
  TWINKLE_MS,
  isLinkable,
  isPlainReply,
  KEY_SEPARATOR,
  lengthOf,
  LINK_SCHEME,
  type LinkView,
  type Mode,
  type LinkOp,
  linkedMarkdown,
  parse,
  parseClick,
  promptTransition,
  type Segment,
  streamingView,
  type Stretch,
  stretches,
  withAnswers,
  writeOpen,
} from "./stretch-core.ts";
import { CURRENT, checkForUpdate, checksEnabled, errorText, installUpdate, knownUpdate } from "./update.ts";

// omp's handle on `extensionRenderers.assistantText`, an internal module: omp calls extension text
// renderers only while it is on, and this is the value it reads.
const textRenderersSetting = await import("@oh-my-pi/pi-coding-agent/extensibility/settings").then(
  module =>
    typeof module.cfgExtensionAssistantTextRenderers?.get === "function" ? module.cfgExtensionAssistantTextRenderers : undefined,
  () => undefined,
);

/** Whether omp draws replies through extension text renderers. */
const textRenderersOn = () => textRenderersSetting?.get(ompSettings) === true;

// omp's bound keys, to name the link hint key in the footer; an internal module, so it may be missing.
const linkHintKey: (() => string) | undefined = await import("@oh-my-pi/pi-coding-agent/config/keybindings/keybindings").then(
  module =>
    typeof module.getKeybindings === "function" ? () => module.getKeybindings().keysFor("app.links.hint").join("/") : undefined,
  () => undefined,
);

const NOTE_TYPE = "cc-stretch.read";
/** Session entry holding one ✦ answer: `{ block, key, text }`, never sent to the model. */
const DEEPEN_TYPE = "omp-stretch.deepen";
/** Output tokens a ✦ press may use, reasoning included, on transports that honour a cap. */
const DEEPEN_MAX_TOKENS = 1500;
const HREF = `https://cc-stretch.invalid/${process.pid}/`;
const CLICK_DIR = join(clickRoot(process.env), String(process.pid));
const CLICKABLE = process.env.TERN_PANE !== undefined;
const FRAME_MS = 33;

/** A text block of one reply: `${message.timestamp}.${contentIndex}`, the index in the whole reply. */
type BlockId = string;

type Growth = { timestamp: number; block: BlockId; key: string; start: number; duration: number };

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
  /** Whether omp lets the reader pick `cc-stretch:` links now; set by the main TUI session outside Tern. */
  linkClicks?: () => boolean;
  /** Draws a reply again through omp's text renderers (`ctx.ui.rerenderMessage`), outside Tern. */
  rerender?: (timestamp: number) => void;
  /** A reply is being drawn, outside Tern: what links it shows may have changed. */
  replyDrawn?: (timestamp: number) => void;
  /** Outside Tern: the footer's line on the ✦ presses running. */
  pressStatus?: (text: string | undefined) => void;
  /** While `redrawAll` runs: the replies drawn so far, by whichever redraw reached them. */
  drawnNow?: Set<number>;
  watcher?: FSWatcher;
  /** For tern-awui's tern-mobile extension: see `bridge` below. */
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
type StretchBridge = {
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
const shared = state as Shared;
const { openKeys, seen, renderedBlocks, answers, running } = shared;
const modeOf = (): Mode => shared.mode ?? "dense";
/** Outside Tern: whether omp lets the reader pick the links the text renderer draws. Tern takes clicks through its plugin. */
const pickable = () => shared.linkClicks?.() === true;
/** One block's text with its ✦ answers spliced in; cached per answer list, which a new answer replaces. */
const splicedCache = new WeakMap<readonly DeepenAnswer[], { text: string; out: string }>();
function spliced(id: BlockId, text: string): string {
  const list = answers.get(id);
  if (list === undefined) return text;
  const hit = splicedCache.get(list);
  if (hit?.text === text) return hit.out;
  const out = withAnswers(text, list);
  splicedCache.set(list, { text, out });
  return out;
}

/**
 * `isPlainReply` for a finished reply. A tool-call step, or a reply cut off by an abort, an error or
 * the token cap, says nothing about whether the model still writes stretches.
 */
function plainVerdict(message: Pick<AssistantMessage, "stopReason" | "content">): boolean | undefined {
  if (message.stopReason !== "stop") return undefined;
  return isPlainReply(message.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("\n\n"));
}

/** Block `id` as links: open stretches drawn open, one growing part-way, and ✦ presses as they run. */
function drawLinks(parts: Segment[], id: BlockId, href: LinkView["href"]): string {
  const open = openKeys.get(id);
  const now = shared.growing?.block === id ? shared.growing : undefined;
  return linkedMarkdown(parts, {
    href,
    isOpen: key => open?.has(key) === true,
    growing: now && { key: now.key, progress: Math.min(1, (Date.now() - now.start) / now.duration) },
    deepen: shared.ask && {
      progress: key => {
        const press = running.get(`${id}\0${key}`);
        return press && { elapsedMs: Date.now() - press.start, partial: press.partial };
      },
    },
  });
}

type TextRenderer = Parameters<ExtensionAPI["registerAssistantTextRenderer"]>[0];

/** A reply is being drawn: count it for `redrawAll`, and what links it shows may have changed. */
function noteDrawn(timestamp: number): void {
  shared.drawnNow?.add(timestamp);
  shared.replyDrawn?.(timestamp);
}

/**
 * omp's assistant text renderer: short forms while streaming, then links (to cc-stretch.invalid
 * for the Tern plugin, or of the scheme this extension claimed), or long forms with stretches off or
 * where no pick can land.
 */
const renderText: TextRenderer = ({ message, contentIndex, text, streaming }) => {
  noteDrawn(message.timestamp);
  if (!text.includes("{{")) return undefined;
  const id: BlockId = `${message.timestamp}.${contentIndex}`;
  const parts = parse(streaming ? text : spliced(id, text));
  if (stretches(parts).length === 0) return undefined;
  if (streaming) return streamingView(parts);
  renderedBlocks.set(id, text);
  if (shared.mode === "off" || (!CLICKABLE && !pickable())) return writeOpen(parts);
  const prefix = CLICKABLE ? HREF : `${LINK_SCHEME}:`;
  return drawLinks(parts, id, (op, index) => `${prefix}${op}/${message.timestamp}/${contentIndex}/${index}`);
};

function attach(): void {
  // A reload imports this file again while the watcher stays: hand out this import's bridge and
  // click reader, so clicks and the phone reach this import's state, not the previous import's.
  shared.bridge = bridge;
  shared.drain = drainClicks;
}

/** Stop taking clicks; the next session start attaches again. */
function detach(): void {
  shared.watcher?.close();
  shared.bridge = undefined;
  shared.watcher = undefined;
  shared.growing = undefined;
  shared.linkClicks = undefined;
  shared.rerender = undefined;
  shared.replyDrawn = undefined;
  shared.pressStatus = undefined;
}

function redraw(timestamp: number): void {
  // omp redraws the reply wherever it is drawn: the viewport, the scrollback, or the link browser.
  shared.rerender?.(timestamp);
}

/**
 * Redraw every reply on screen. In a plain terminal, redrawing one with rows in scrollback rebuilds
 * the whole scrollback, which draws the others: oldest first, and each is skipped once drawn.
 */
function redrawAll(): void {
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

type Found = { stretch: Stretch; index: number };

/** The block's stretches, ✦ answers spliced in, as its links number them. */
function allStretches(timestamp: number, blockIndex: number): Stretch[] {
  const text = renderedBlocks.get(`${timestamp}.${blockIndex}`);
  return text === undefined ? [] : stretches(parse(spliced(`${timestamp}.${blockIndex}`, text)));
}

function stretchAt(timestamp: number, blockIndex: number, pick: (all: Stretch[]) => number): Found | undefined {
  const all = allStretches(timestamp, blockIndex);
  const index = pick(all);
  const stretch = all[index];
  return stretch === undefined ? undefined : { stretch, index };
}

function click(op: LinkOp, timestamp: number, blockIndex: number, index: number): void {
  const found = stretchAt(timestamp, blockIndex, () => index);
  if (found === undefined || !isLinkable(found.stretch)) return;
  if (op === "deepen") void deepen(timestamp, blockIndex, found);
  else setOpen(timestamp, blockIndex, found.stretch.key, op === "open", found);
}

/** Outside Tern, tell the footer how long the oldest ✦ press has run, or that none is left. */
function showPresses(): void {
  const [oldest] = running.values();
  shared.pressStatus?.(oldest && `${DEEPEN} writing… ${Math.floor((Date.now() - oldest.start) / 1000)}s`);
}

/**
 * A ✦ press: ask the model, in a side turn over the whole conversation, for what comes next inside
 * one fully open stretch. While it waits the ✦ twinkles with a seconds count, the answer streams in
 * where it will land, and the finished answer stays there as a new open `✦` stretch.
 */
async function deepen(timestamp: number, blockIndex: number, found: Found): Promise<void> {
  const { stretch } = found;
  const id: BlockId = `${timestamp}.${blockIndex}`;
  const tag = `${id}\0${stretch.key}`;
  const signal = shared.presses?.signal;
  const open = (key: string) => openKeys.get(id)?.has(key) === true;
  if (!shared.ask || !signal || running.has(tag) || !isLinkable(stretch) || !canDeepen(stretch, open)) return;
  const press = { start: Date.now(), partial: "" };
  running.set(tag, press);
  // While the press runs, the twinkle and the seconds move even before any text arrives. A plain
  // terminal counts in the footer instead: each redraw of a reply with rows in scrollback would
  // rebuild the scrollback, so the answer appears once, when it is done.
  const tick = () => {
    if (running.get(tag) !== press) return;
    try {
      if (CLICKABLE) redraw(timestamp);
      else showPresses();
    } catch {}
    setTimeout(tick, TWINKLE_MS).unref();
  };
  tick();
  try {
    const parents = allStretches(timestamp, blockIndex)
      .filter(s => stretch.key.startsWith(s.key + KEY_SEPARATOR))
      .map(s => s.short);
    const section = writeOpen(stretch.long);
    const reply = await shared.ask(deepenPrompt(section, parents), delta => {
      press.partial += delta;
    }, signal);
    // A switch or a /tree move aborted the press; a fork keeps it, and it lands in the forked session.
    if (signal.aborted) return;
    const text = renderedBlocks.get(id);
    const answer = text === undefined ? undefined : spliceAnswer(text, answers.get(id) ?? [], stretch.key, reply);
    if (answer === undefined) {
      shared.warn?.(`${DEEPEN} The answer came back empty, too long or with broken markup; press again to retry.`);
      return;
    }
    answers.set(id, [...(answers.get(id) ?? []), { key: stretch.key, text: answer.text }]);
    shared.deepened.push({ section, text: answer.text });
    shared.save?.({ block: id, section, key: stretch.key, text: answer.text });
    shared.wrote?.(answer.nested.filter(isLinkable).map(s => ({ id: `${id}\0${s.key}`, short: s.short })));
    // Open at once, without growing: the streamed text is already on screen.
    const open = openKeys.get(id) ?? new Set<string>();
    openKeys.set(id, open);
    open.add(answer.key);
    seen.add(`${id}\0${answer.key}`);
  } catch (error) {
    if (!signal.aborted) shared.warn?.(`${DEEPEN} failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    running.delete(tag);
    if (!CLICKABLE) showPresses();
    redraw(timestamp);
  }
}

/**
 * Open (growing it in place) or close a stretch; one of a reply not on screen only changes state.
 * `found` is the stretch when the caller already parsed its block.
 */
function setOpen(timestamp: number, blockIndex: number, key: string, isOpen: boolean, found?: Found): void {
  const id: BlockId = `${timestamp}.${blockIndex}`;
  const open = openKeys.get(id) ?? new Set<string>();
  openKeys.set(id, open);
  if (!isOpen) {
    // Closing a stretch closes everything nested in it.
    for (const k of [...open]) if (k === key || k.startsWith(key + KEY_SEPARATOR)) open.delete(k);
    if (shared.growing?.block === id) shared.growing = undefined;
    redraw(timestamp);
    return;
  }
  if (open.has(key)) return;
  open.add(key);
  seen.add(`${id}\0${key}`);
  const motion = readSaved().motion ?? "grow";
  // A plain terminal redraws a reply with rows in scrollback by rebuilding the scrollback: no growth.
  if (!CLICKABLE || motion === "instant") {
    redraw(timestamp);
    return;
  }
  const at = found ?? stretchAt(timestamp, blockIndex, all => all.findIndex(s => s.key === key));
  if (at === undefined) return;
  const duration = Math.min(motion === "fast" ? 200 : 700, 45 * lengthOf(at.stretch.long ?? []));
  const now: Growth = { timestamp, block: id, key, start: Date.now(), duration };
  const previous = shared.growing;
  shared.growing = now;
  // The growth this one replaces stops ticking: draw its reply at full length.
  if (previous !== undefined && previous.timestamp !== timestamp) redraw(previous.timestamp);
  const tick = () => {
    try {
      if (shared.growing !== now) return;
      if (Date.now() - now.start >= now.duration) shared.growing = undefined;
      else setTimeout(tick, FRAME_MS).unref();
      redraw(timestamp);
    } catch {
      shared.growing = undefined;
    }
  };
  tick();
}

const bridge: StretchBridge = {
  version: 1,
  state: () => {
    const presses: Record<BlockId, { key: string; seconds: number; partial: string }[]> = {};
    for (const [tag, press] of running) {
      const [block = "", key = ""] = tag.split("\0");
      // Whole seconds, so a press changes the reported state once a second, not every redraw.
      (presses[block] ??= []).push({ key, seconds: Math.floor((Date.now() - press.start) / 1000), partial: press.partial });
    }
    return {
      off: shared.mode === "off",
      open: Object.fromEntries([...openKeys].filter(([, keys]) => keys.size > 0).map(([id, keys]) => [id, [...keys]])),
      deepen: shared.ask !== undefined && CLICKABLE,
      answers: Object.fromEntries([...answers].filter(([, list]) => list.length > 0)),
      running: presses,
    };
  },
  setOpen: (block, key, open) => {
    const match = /^(\d+)\.(\d+)$/.exec(block);
    if (match && key !== "") setOpen(Number(match[1]), Number(match[2]), key, open);
  },
  deepen: (block, key) => {
    const match = /^(\d+)\.(\d+)$/.exec(block);
    if (!match || key === "") return;
    const [timestamp, blockIndex] = [Number(match[1]), Number(match[2])];
    const found = stretchAt(timestamp, blockIndex, all => all.findIndex(s => s.key === key));
    if (found !== undefined && isLinkable(found.stretch)) void deepen(timestamp, blockIndex, found);
  },
};

function drainClicks(): void {
  for (const name of readdirSync(CLICK_DIR)) {
    if (!name.endsWith(".click")) continue;
    const path = join(CLICK_DIR, name);
    let body: string;
    try {
      body = readFileSync(path, "utf8").trim();
      // Tern writes in place: an empty file is still being written and fires another event.
      if (body === "") continue;
      unlinkSync(path);
    } catch {
      continue;
    }
    const found = parseClick(body);
    if (found) click(found.op, found.timestamp, found.blockIndex, found.index);
  }
}

function watchClicks(): void {
  if (shared.watcher) return;
  mkdirSync(CLICK_DIR, { recursive: true, mode: 0o700 });
  // A killed omp (closed pane) never runs its exit hook: drop directories of dead processes.
  const root = dirname(CLICK_DIR);
  for (const name of readdirSync(root)) {
    try {
      process.kill(Number(name), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(join(root, name), { recursive: true, force: true });
    }
  }
  // The callback runs outside handler isolation: a throw here would end the session.
  shared.watcher = watch(CLICK_DIR, () => {
    try {
      shared.drain?.();
    } catch {}
  });
  shared.watcher.unref();
  if (!shared.exitHook) {
    shared.exitHook = true;
    process.once("exit", () => rmSync(CLICK_DIR, { recursive: true, force: true }));
  }
}

/** What `/stretch` last chose, for every omp process: `{ "mode": "off" | "light" | "dense" | "section", "motion": "grow" | "fast" | "instant" }`. */
const MODE_FILE = join(homedir(), ".omp", "agent", "stretch.json");

type Saved = { mode?: Mode; motion?: Motion };

function readSaved(): Saved {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(MODE_FILE, "utf8"));
  } catch {
    return {};
  }
  if (!saved || typeof saved !== "object") return {};
  const { mode, motion } = saved as Record<string, unknown>;
  return { mode: isMode(mode) ? mode : undefined, motion: isMotion(motion) ? motion : undefined };
}

/** Merged into what is saved, written whole and renamed into place, so a process reading it never sees half a file. */
function save(change: Saved): void {
  const temp = `${MODE_FILE}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...readSaved(), ...change })}\n`);
  renameSync(temp, MODE_FILE);
}

type Motion = "grow" | "fast" | "instant";

const MOTION_CHOICES: { value: Motion; description: string }[] = [
  { value: "grow", description: "Default: an opened stretch grows in over up to 0.7 seconds" },
  { value: "fast", description: "An opened stretch grows in over 0.2 seconds" },
  { value: "instant", description: "An opened stretch shows whole at once" },
];

const isMotion = (value: unknown): value is Motion => MOTION_CHOICES.some(choice => choice.value === value);

const MODE_CHOICES: { value: Mode; description: string }[] = [
  { value: "dense", description: "Default: only each paragraph's gist in view, stretches used heavily" },
  { value: "light", description: "A sentence or two per paragraph in view, stretches used sparingly" },
  { value: "section", description: "Experimental: one line per section under a heading, dense inside" },
  { value: "off", description: "Plain replies, no stretches" },
];

const isMode = (value: unknown): value is Mode => MODE_CHOICES.some(choice => choice.value === value);

/** What `/stretch status` reports: this process's mode, the saved one, and what actually draws and clicks. */
function statusText(update = knownUpdate()): string {
  const { mode: saved, motion = "grow" } = readSaved();
  const savedText =
    saved === undefined ? `nothing saved in ${MODE_FILE} (default dense)` : `${saved} (${MODE_FILE})`;
  const pending = saved !== undefined && saved !== modeOf() ? `; switches to ${saved} on the next message` : "";
  const drawing = textRenderersOn()
    ? "omp's text renderer"
    : "off: Extension Reply Renderers is off, so replies show as written";
  const clicks = CLICKABLE
    ? !textRenderersOn()
      ? `off: ${TERN_HELP}; stretches are not requested`
      : shared.watcher
        ? `on (Tern; needs the omp-stretch Tern plugin; clicks land in ${CLICK_DIR})`
        : `off: click watcher not running on ${CLICK_DIR}`
    : pickable()
      ? "on: the link hint key (app.links.hint) tags each stretch to pick, or click one with tui.mouse on"
      : `off: ${PICK_HELP}; stretches drawn open`;
  return [
    `Stretchtext in this omp: ${modeOf()}${pending}`,
    `Saved for every session: ${savedText}`,
    `Reply drawing: ${drawing}`,
    `Clicks: ${clicks}`,
    `Motion: ${motion}${CLICKABLE ? "" : " (Tern only: a plain terminal opens stretches at once)"}`,
    `Version: ${CURRENT}${update ? `; ${update} is out: /stretch update` : ""}`,
  ].join("\n");
}

/** Footer status keys in a plain terminal: how to open a stretch, and the ✦ presses running. */
const PICK_STATUS_KEY = "stretch";
const PRESS_STATUS_KEY = "stretch-press";

/** The footer's line on opening a stretch: the key as bound, or the mouse where it is unbound. */
function pickHint(): string {
  const key = linkHintKey?.();
  return key === "" ? "Click a stretch to open it" : `${key ?? "app.links.hint"}: open a stretch`;
}

/** What makes `cc-stretch:` links pickable in a plain terminal. */
const PICK_HELP =
  "needs Tools → Extensions → Extension Reply Renderers (extensionRenderers.assistantText) on, and the link hint key (app.links.hint) bound or tui.mouse on";

/** What draws stretch links in Tern. */
const TERN_HELP = "turn on Tools → Extensions → Extension Reply Renderers (extensionRenderers.assistantText)";

export default function stretch(pi: ExtensionAPI): void {
  attach();
  pi.registerAssistantTextRenderer(renderText);
  if (!CLICKABLE) {
    pi.registerLinkScheme(LINK_SCHEME);
    // Redraws go through the main session's UI, which is also the one a focused subagent's pick gets.
    pi.on("link_activate", ({ url, scheme }) => {
      const found = parseClick(url.slice(scheme.length + 1));
      if (found) click(found.op, found.timestamp, found.blockIndex, found.index);
    });
  }
  /** Linkable stretches of the main session's replies since the last note. */
  let pending: { id: string; short: string }[] = [];
  shared.wrote = written => pending.push(...written);
  /** The mode the last prompt asked the model for; unset before this import's first prompt. */
  let prompted: Mode | undefined;
  /** The main session's last long reply had no stretches: the next prompt reminds the model once. */
  let lastPlain = false;
  const isMainTui = (ctx: { mode: string; agent: { kind: string } }) => ctx.mode === "tui" && ctx.agent.kind === "main";
  /**
   * Whether the reader can open a stretch: through the Tern plugin on links omp's text renderers
   * draw, or by picking the links omp routes here.
   */
  const pickableIn = (ctx: ExtensionContext) =>
    CLICKABLE ? textRenderersOn() : ctx.ui.getLinkClicksAvailable?.() === true;
  const active = (ctx: ExtensionContext) => isMainTui(ctx) && pickableIn(ctx) && shared.mode !== "off";
  /** The last reply the footer hint was decided for, and the hint shown. */
  let hintReply: AssistantMessage | undefined;
  let hintShown: string | undefined;
  /**
   * In a plain terminal, show in the footer how to open a stretch while the last reply, `message`,
   * has one to open; Tern readers click instead.
   */
  const syncPickHint = (ctx: ExtensionContext, message: AssistantMessage | undefined) => {
    if (CLICKABLE || !isMainTui(ctx)) return;
    hintReply = message;
    const openable =
      message !== undefined &&
      active(ctx) &&
      message.content.some(
        block => block.type === "text" && block.text.includes("{{") && stretches(parse(block.text)).some(isLinkable),
      );
    const hint = openable ? pickHint() : undefined;
    if (hint === hintShown) return;
    hintShown = hint;
    ctx.ui.setStatus?.(PICK_STATUS_KEY, hint);
  };
  // A process's first import starts from the saved mode; the model has no guide yet, so no note.
  shared.mode ??= readSaved().mode;

  /** Switch this process to `next`: the next prompt tells the model, and `off` changes redraw replies. */
  const applyMode = (next: Mode) => {
    if (modeOf() === next) return;
    const linksChange = (modeOf() === "off") !== (next === "off");
    shared.mode = next;
    if (!linksChange) return;
    pending = [];
    // Redraw replies on screen: links when on, fully open text when off.
    redrawAll();
  };

  /**
   * In the background, at most hourly per process: a newer release no omp process announced yet
   * gets one notice. A long-running omp hears of a release on its first prompt after the daily check.
   */
  const announceUpdate = (ctx: ExtensionContext) => {
    const now = Date.now();
    if (now < (shared.nextUpdateCheck ?? 0) || !checksEnabled()) return;
    shared.nextUpdateCheck = now + 60 * 60 * 1000;
    void checkForUpdate()
      .then(latest => {
        if (latest) ctx.ui.notify(`omp-stretch ${latest} is out (you have ${CURRENT}): /stretch update`, "info");
      })
      .catch(() => undefined);
  };

  /** Save `mode` for every process and switch this one; a failed save keeps the current mode. */
  const chooseMode = (mode: Mode, ctx: ExtensionContext) => {
    // Saved first: the next prompt syncs every process to the saved mode, this one included.
    try {
      save({ mode });
    } catch (error) {
      ctx.ui.notify(`Stretchtext stays ${modeOf()}: saving ${mode} failed: ${String(error)}`, "warning");
      return;
    }
    applyMode(mode);
    announceMode(ctx);
  };

  /** Save `motion` for every process; each opening reads it, so it applies at once everywhere. */
  const chooseMotion = (motion: Motion, ctx: ExtensionContext) => {
    try {
      save({ motion });
    } catch (error) {
      ctx.ui.notify(`Saving motion ${motion} failed: ${String(error)}`, "warning");
      return;
    }
    ctx.ui.notify(`Stretches open with motion ${motion} in every omp session.`, "info");
  };

  /** The motion choices, the saved one selected. */
  const openMotionMenu = async (ctx: ExtensionContext) => {
    const current = readSaved().motion ?? "grow";
    const items = MOTION_CHOICES.map(({ value, description }) => ({
      label: value === current ? `${value} (current)` : value,
      description,
      value,
    }));
    const picked = await ctx.ui.select(
      "How an opened stretch appears",
      items.map(({ label, description }) => ({ label, description })),
      { initialIndex: MOTION_CHOICES.findIndex(choice => choice.value === current) },
    );
    const choice = items.find(item => item.label === picked);
    if (choice) chooseMotion(choice.value, ctx);
  };

  const announceMode = (ctx: ExtensionContext) => {
    const where = pickableIn(ctx) ? "" : " (here stretches are never requested: see /stretch status)";
    ctx.ui.notify(`Stretchtext is ${modeOf()} for every omp session${where}.`, "info");
  };

  const runUpdate = async (ctx: ExtensionContext) => {
    ctx.ui.notify("Updating omp-stretch…", "info");
    try {
      ctx.ui.notify(await installUpdate((command, argv) => pi.exec(command, argv, { timeout: 120_000 })), "info");
    } catch (error) {
      ctx.ui.notify(`omp-stretch update failed: ${errorText(error)}`, "warning");
    }
  };

  /** `/stretch` alone: the status above a list of the modes, the current one selected, the motion and the update. */
  const openMenu = async (ctx: ExtensionContext) => {
    // The saved mode, not this process's: Enter on the preselected row must not revert another session's pick.
    const saved = readSaved();
    const current = saved.mode ?? modeOf();
    const update = knownUpdate();
    const items = [
      ...MODE_CHOICES.map(choice => ({
        label: choice.value === current ? `${choice.value} (current)` : choice.value,
        description: choice.description,
        run: () => chooseMode(choice.value, ctx),
      })),
      {
        label: `Motion: ${saved.motion ?? "grow"}`,
        description: "How an opened stretch appears: grow, fast or instant",
        run: () => openMotionMenu(ctx),
      },
      {
        label: update ? `Update to ${update}` : "Update",
        description: update ? `You have ${CURRENT}; restart omp after it installs` : "Install the latest omp-stretch release",
        run: () => runUpdate(ctx),
      },
    ];
    const picked = await ctx.ui.select(
      statusText(update),
      items.map(({ label, description }) => ({ label, description })),
      { initialIndex: MODE_CHOICES.findIndex(choice => choice.value === current) },
    );
    await items.find(item => item.label === picked)?.run();
  };

  pi.registerCommand("stretch", {
    description:
      "Stretchtext replies for every omp session: a menu, or /stretch dense | light | section | off | motion grow | fast | instant | status | update",
    getArgumentCompletions: prefix => {
      const typed = prefix.trimStart().toLowerCase();
      if (typed.startsWith("motion ")) {
        const want = typed.slice("motion ".length).trim();
        const current = readSaved().motion ?? "grow";
        return MOTION_CHOICES.filter(choice => choice.value.startsWith(want)).map(choice => ({
          value: `motion ${choice.value}`,
          label: choice.value === current ? `${choice.value} (current)` : choice.value,
          description: choice.description,
        }));
      }
      const modes = MODE_CHOICES.filter(choice => choice.value.startsWith(typed.trim())).map(choice => ({
        ...choice,
        label: choice.value === modeOf() ? `${choice.value} (current)` : choice.value,
      }));
      const extra = [
        { value: "motion", label: "motion", description: "How an opened stretch appears: grow, fast or instant" },
        { value: "status", label: "status", description: "Show this session's mode, the saved mode, and whether clicks work" },
        { value: "update", label: "update", description: "Install the latest omp-stretch release" },
      ];
      return [...modes, ...extra.filter(choice => choice.value.startsWith(typed.trim()))];
    },
    handler: async (args, ctx) => {
      const [arg = "", value, ...rest] = args.trim().toLowerCase().split(/\s+/);
      const usage = () =>
        ctx.ui.notify("Usage: /stretch [dense | light | section | off | motion grow|fast|instant | status | update]", "warning");
      if (rest.length > 0 || (value !== undefined && arg !== "motion")) usage();
      else if (isMode(arg)) chooseMode(arg, ctx);
      else if (arg === "motion" && isMotion(value)) chooseMotion(value, ctx);
      else if (arg === "motion" && value === undefined) {
        if (ctx.hasUI) await openMotionMenu(ctx);
        else ctx.ui.notify(`Stretches open with motion ${readSaved().motion ?? "grow"}.`, "info");
      } else if (arg === "status") ctx.ui.notify(statusText(), "info");
      else if (arg === "update") await runUpdate(ctx);
      else if (arg !== "") usage();
      else if (ctx.hasUI) await openMenu(ctx);
      else announceMode(ctx);
    },
  });

  /**
   * Follow the main session: its side turn and entries for ✦. Unless `keepPresses` (a fork, whose
   * transcript stays on screen), presses still running are abandoned.
   */
  const followSession = (ctx: ExtensionContext, keepPresses = false) => {
    if (!keepPresses || !shared.presses) {
      shared.presses?.abort();
      shared.presses = new AbortController();
    }
    // Same model, system prompt, tools and history as the main turn, so the provider serves all of it
    // from the prompt cache; `tools: false` would change the prefix and miss it entirely. The output
    // cap bounds a press's cost, but only where it leaves the request as it is: on a budget-thinking
    // model a cap turns thinking off, which changes the cached request, and Codex or Cursor refuse a
    // cap before inference. `dedupeReply: false` hands over the reply whole; spliceAnswer judges it.
    shared.ask = ctx.runEphemeralTurn
      ? async (promptText, onDelta, signal) => {
          const thinking = ctx.model?.thinking?.mode;
          const budget = thinking === "budget" || thinking === "anthropic-budget-effort";
          const turn = { promptText, onTextDelta: onDelta, signal, dedupeReply: false };
          if (budget && String(pi.getThinkingLevel()) !== "off") return (await ctx.runEphemeralTurn!(turn)).replyText;
          try {
            return (await ctx.runEphemeralTurn!({ ...turn, maxTokens: DEEPEN_MAX_TOKENS })).replyText;
          } catch (error) {
            if (!String(error).includes("Omit the cap")) throw error;
            return (await ctx.runEphemeralTurn!(turn)).replyText;
          }
        }
      : undefined;
    shared.save = entry => pi.appendEntry(DEEPEN_TYPE, entry);
    shared.warn = message => ctx.ui.notify(message, "warning");
    // Answers live in the session file, so a resumed or reloaded session shows them again. Those
    // after the branch's last note that reported answers were never reported: the next note does.
    answers.clear();
    shared.deepened.length = 0;
    lastPlain = false;
    let lastReply: AssistantMessage | undefined;
    type Entry = { type?: string; customType?: string; content?: unknown; data?: unknown; message?: { role?: string; content?: unknown } };
    for (const entry of ctx.sessionManager.getBranch() as Entry[]) {
      if (entry.type === "message") {
        // As live: a prompt carries any reminder, and the replies after it decide the next one.
        if (entry.message?.role === "user") lastPlain = false;
        if (entry.message?.role === "assistant" && Array.isArray(entry.message.content)) {
          lastPlain = plainVerdict(entry.message as AssistantMessage) ?? lastPlain;
          lastReply = entry.message as AssistantMessage;
        }
        continue;
      }
      if (entry.type === "custom_message" && entry.customType === NOTE_TYPE) {
        if (typeof entry.content === "string" && entry.content.includes(DEEPEN_REPORTED)) shared.deepened.length = 0;
        continue;
      }
      if (entry.type !== "custom" || entry.customType !== DEEPEN_TYPE) continue;
      const data = entry.data as Partial<{ block: string; section: string; key: string; text: string }> | undefined;
      if (typeof data?.block !== "string" || typeof data.key !== "string" || typeof data.text !== "string") continue;
      answers.set(data.block, [...(answers.get(data.block) ?? []), { key: data.key, text: data.text }]);
      shared.deepened.push({ section: data.section ?? "", text: data.text });
    }
    syncPickHint(ctx, lastReply);
  };

  pi.on("session_start", (_event, ctx) => {
    attach();
    if (!isMainTui(ctx)) return;
    followSession(ctx);
    announceUpdate(ctx);
    shared.rerender = timestamp => ctx.ui.rerenderMessage?.(timestamp);
    if (!CLICKABLE) {
      shared.linkClicks = () => ctx.ui.getLinkClicksAvailable?.() === true;
      shared.pressStatus = text => ctx.ui.setStatus?.(PRESS_STATUS_KEY, text);
      // Links appear and vanish without a new reply: a loaded session's become pickable only after
      // it loads, and `/stretch off` or a change of omp's settings redraws them open.
      shared.replyDrawn = timestamp => {
        if (hintReply?.timestamp === timestamp) syncPickHint(ctx, hintReply);
      };
      return;
    }
    watchClicks();
  });
  pi.on("session_switch", (event, ctx) => {
    attach();
    pending = [];
    if (isMainTui(ctx)) followSession(ctx, event.reason === "fork");
    // A fork keeps the transcript on screen, so its replies must stay clickable.
    if (event.reason === "fork") return;
    renderedBlocks.clear();
  });
  // /tree moves to another branch of the same session: its answers and unreported notes differ.
  pi.on("session_tree", (_event, ctx) => {
    if (!isMainTui(ctx)) return;
    followSession(ctx);
    redrawAll();
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.agent.kind === "main") detach();
  });

  pi.on("message_end", (event, ctx) => {
    const { message } = event;
    if (message.role !== "assistant") return;
    if (isMainTui(ctx)) lastPlain = plainVerdict(message) ?? lastPlain;
    syncPickHint(ctx, message);
    if (!active(ctx)) return;
    message.content.forEach((block, i) => {
      if (block.type !== "text" || !block.text.includes("{{")) return;
      for (const s of stretches(parse(block.text))) {
        if (isLinkable(s)) pending.push({ id: `${message.timestamp}.${i}\0${s.key}`, short: s.short });
      }
    });
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (!isMainTui(ctx)) return;
    announceUpdate(ctx);
    // Another omp process may have changed the saved mode since this one's last prompt.
    const saved = readSaved().mode;
    if (saved !== undefined) applyMode(saved);
    // Where no pick can land, the model writes no stretches: they could only show open.
    const mode = pickableIn(ctx) ? modeOf() : "off";
    // A mode the model was not prompted with last time: the switch note tells it.
    const told = prompted !== undefined && prompted !== mode ? mode : undefined;
    prompted = mode;
    const transition = promptTransition(event.systemPrompt, mode, told, pending, seen, lastPlain);
    const added = mode === "off" ? undefined : deepenNote(shared.deepened.splice(0));
    const content = [transition.content, added].filter(text => text !== undefined).join(" ") || undefined;
    if (mode !== "off") {
      lastPlain = false;
      pending = [];
      // The note just reported every opening that counts; later ones belong to replies still to come.
      seen.clear();
    }
    return {
      systemPrompt: transition.systemPrompt,
      message: content === undefined ? undefined : { customType: NOTE_TYPE, content, display: false },
    };
  });
}
