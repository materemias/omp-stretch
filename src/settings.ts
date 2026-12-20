import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { settings as ompSettings } from "@oh-my-pi/pi-coding-agent";
import type { Mode } from "../stretch-core.ts";
import { CLICK_DIR, CLICKABLE, modeOf, pickable, shared } from "./state.ts";
import { CURRENT, knownUpdate } from "./update.ts";

// omp's handle on `extensionRenderers.assistantText`, an internal module: omp calls extension text
// renderers only while it is on, and this is the value it reads.
const textRenderersSetting = await import("@oh-my-pi/pi-coding-agent/extensibility/settings").then(
  module =>
    typeof module.cfgExtensionAssistantTextRenderers?.get === "function" ? module.cfgExtensionAssistantTextRenderers : undefined,
  () => undefined,
);

/** Whether omp draws replies through extension text renderers. */
export const textRenderersOn = () => textRenderersSetting?.get(ompSettings) === true;

/** What `/stretch` last chose, for every omp process: `{ "mode": "off" | "light" | "dense" | "section", "motion": "grow" | "fast" | "instant" }`. */
const MODE_FILE = join(homedir(), ".omp", "agent", "stretch.json");

type Saved = { mode?: Mode; motion: Motion };

/** The saved settings as written, unknown keys included; `{}` when nothing is saved yet. Throws when the file is unreadable. */
function readFile(): Record<string, unknown> {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(MODE_FILE, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  return saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
}

/** The saved mode, if any, and motion, `grow` unless saved; a broken file reads as nothing saved. */
export function readSaved(): Saved {
  let saved: Record<string, unknown> = {};
  try {
    saved = readFile();
  } catch {}
  const { mode, motion } = saved;
  return { mode: isMode(mode) ? mode : undefined, motion: isMotion(motion) ? motion : "grow" };
}

/**
 * Merged into what is saved, keys this version does not know included, written whole and renamed into
 * place, so a process reading it never sees half a file. A file that cannot be read is not overwritten.
 */
export function save(change: Partial<Saved>): void {
  const temp = `${MODE_FILE}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...readFile(), ...change })}\n`);
  renameSync(temp, MODE_FILE);
}

export type Motion = "grow" | "fast" | "instant";

export const MOTION_CHOICES: { value: Motion; description: string }[] = [
  { value: "grow", description: "Default: an opened stretch grows in over up to 0.7 seconds" },
  { value: "fast", description: "An opened stretch grows in over 0.2 seconds" },
  { value: "instant", description: "An opened stretch shows whole at once" },
];

export const isMotion = (value: unknown): value is Motion => MOTION_CHOICES.some(choice => choice.value === value);

export const MODE_CHOICES: { value: Mode; description: string }[] = [
  { value: "dense", description: "Default: only each paragraph's gist in view, stretches used heavily" },
  { value: "light", description: "A sentence or two per paragraph in view, stretches used sparingly" },
  { value: "section", description: "Experimental: one line per section under a heading, dense inside" },
  { value: "off", description: "Plain replies, no stretches" },
];

export const isMode = (value: unknown): value is Mode => MODE_CHOICES.some(choice => choice.value === value);

/** What `/stretch status` reports: this process's mode, the saved one, and what actually draws and clicks. */
export function statusText(update = knownUpdate()): string {
  const { mode: saved, motion } = readSaved();
  const savedText =
    saved === undefined ? `nothing saved in ${MODE_FILE} (default dense)` : `${saved} (${MODE_FILE})`;
  const pending = saved !== undefined && saved !== modeOf() ? `; switches to ${saved} on the next message` : "";
  const drawing = textRenderersOn()
    ? "omp's text renderer"
    : "off: Extension Reply Renderers is off, so replies show as written";
  const clicks = CLICKABLE
    ? pickable()
      ? "on (Tern routes link clicks to omp; the Tern plugin is not needed)"
      : !textRenderersOn()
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

/** What makes `cc-stretch:` links pickable in a plain terminal. */
const PICK_HELP =
  "needs Tools → Extensions → Extension Reply Renderers (extensionRenderers.assistantText) on, and the link hint key (app.links.hint) bound or tui.mouse on";

/** What draws stretch links in Tern. */
const TERN_HELP = "turn on Tools → Extensions → Extension Reply Renderers (extensionRenderers.assistantText)";
