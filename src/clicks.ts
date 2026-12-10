import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import {
  canDeepen,
  DEEPEN,
  deepenPrompt,
  isLinkable,
  KEY_SEPARATOR,
  lengthOf,
  type LinkOp,
  parse,
  parseClick,
  spliceAnswer,
  type Stretch,
  stretches,
  TWINKLE_MS,
  writeOpen,
} from "../stretch-core.ts";
import { readSaved } from "./settings.ts";
import {
  answers,
  type BlockId,
  CLICK_DIR,
  CLICKABLE,
  type Growth,
  openKeys,
  redraw,
  renderedBlocks,
  running,
  seen,
  shared,
  spliced,
  type StretchBridge,
} from "./state.ts";

const FRAME_MS = 33;

export function attach(): void {
  // A reload imports this file again while the watcher stays: hand out this import's bridge and
  // click reader, so clicks and the phone reach this import's state, not the previous import's.
  shared.bridge = bridge;
  shared.drain = drainClicks;
}

/** Stop taking clicks; the next session start attaches again. */
export function detach(): void {
  shared.watcher?.close();
  shared.bridge = undefined;
  shared.watcher = undefined;
  shared.growing = undefined;
  shared.linkClicks = undefined;
  shared.rerender = undefined;
  shared.replyDrawn = undefined;
  shared.pressStatus = undefined;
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

export function click(op: LinkOp, timestamp: number, blockIndex: number, index: number): void {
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

export function watchClicks(): void {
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
