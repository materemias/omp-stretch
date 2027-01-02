// Stretchtext replies for omp, after pro-vi/cc-stretch (MIT): the model writes `{{short|long}}`, the
// chat shows each short form as a link, and picking it grows it in place. The session keeps the
// model's markup as written.
//
// omp's assistant text renderer draws `cc-stretch:` links wherever omp lets the reader pick them and
// hands the pick to `link_activate`: by hint tag or click in a plain terminal, by click in a Tern
// that routes link clicks back (its `links` feature). In any other Tern pane, clicks reach omp
// through the `omp-stretch` Tern plugin (tern-plugin/) instead, which claims links to cc-stretch.invalid and
// drops each as a file in this process's click directory. Where no pick can land, stretches are
// drawn open and the model is not asked to write them.
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import {
  type BranchEntry,
  DEEPEN_REPORTED,
  deepenNote,
  guideMissed,
  isLinkable,
  isPlainReply,
  notedMode,
  LINK_SCHEME,
  type Mode,
  parse,
  parseClick,
  promptTransition,
  stretches,
} from "./stretch-core.ts";
import { attach, click, detach, watchClicks } from "./src/clicks.ts";
import { renderText } from "./src/render.ts";
import {
  isMode,
  isMotion,
  MODE_CHOICES,
  type Motion,
  MOTION_CHOICES,
  readSaved,
  save,
  statusText,
  textRenderersOn,
} from "./src/settings.ts";
import { answers, CLICKABLE, modeOf, pickable, redrawAll, renderedBlocks, seen, shared } from "./src/state.ts";
import { CURRENT, checkForUpdate, checksEnabled, errorText, installUpdate, knownUpdate } from "./src/update.ts";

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

/**
 * `isPlainReply` for a finished reply. A tool-call step, or a reply cut off by an abort, an error or
 * the token cap, says nothing about whether the model still writes stretches.
 */
function plainVerdict(message: Pick<AssistantMessage, "stopReason" | "content">): boolean | undefined {
  if (message.stopReason !== "stop") return undefined;
  return isPlainReply(message.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("\n\n"));
}

/** Footer status keys in a plain terminal: how to open a stretch, and the ✦ presses running. */
const PICK_STATUS_KEY = "stretch";
const PRESS_STATUS_KEY = "stretch-press";

/** The footer's line on opening a stretch: the key as bound, or the mouse where it is unbound. */
function pickHint(): string {
  const key = linkHintKey?.();
  return key === "" ? "Click a stretch to open it" : `${key ?? "app.links.hint"}: open a stretch`;
}

export default function stretch(pi: ExtensionAPI): void {
  attach();
  pi.registerAssistantTextRenderer(renderText);
  pi.registerLinkScheme(LINK_SCHEME);
  // Redraws go through the main session's UI, which is also the one a focused subagent's pick gets.
  pi.on("link_activate", ({ url, scheme }) => {
    const found = parseClick(url.slice(scheme.length + 1));
    if (found) click(found.op, found.timestamp, found.blockIndex, found.index);
  });
  /** Linkable stretches of the main session's replies since the last note. */
  let pending: { id: string; short: string }[] = [];
  shared.wrote = written => pending.push(...written);
  /** The mode the last prompt asked the model for; unset before this import's first prompt. */
  let prompted: Mode | undefined;
  /** The main session's last long reply had no stretches: the next prompt reminds the model once. */
  let lastPlain = false;
  const isMainTui = (ctx: { mode: string; agent: { kind: string } }) => ctx.mode === "tui" && ctx.agent.kind === "main";
  /**
   * Whether the reader can open a stretch: by picking the links omp routes here, or in a Tern pane
   * through the Tern plugin on links omp's text renderers draw.
   */
  const canOpen = () => pickable() || (CLICKABLE && textRenderersOn());
  const active = (ctx: ExtensionContext) => isMainTui(ctx) && canOpen() && shared.mode !== "off";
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
    const current = readSaved().motion;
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
    const where = canOpen() ? "" : " (here stretches are never requested: see /stretch status)";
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
        label: `Motion: ${saved.motion}`,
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
        const current = readSaved().motion;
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
        else ctx.ui.notify(`Stretches open with motion ${readSaved().motion}.`, "info");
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
    type Entry = BranchEntry & { data?: unknown };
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
        if (typeof entry.content !== "string") continue;
        if (entry.content.includes(DEEPEN_REPORTED)) shared.deepened.length = 0;
        // A note stays in the conversation: after a restart, a mode that differs from it needs a new one.
        prompted = notedMode(entry.content) ?? prompted;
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
    shared.linkClicks = () => ctx.ui.getLinkClicksAvailable?.() === true;
    if (!CLICKABLE) {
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
    const mode = canOpen() ? modeOf() : "off";
    // A mode the model was not prompted with last time: the switch note tells it.
    const told = prompted !== undefined && prompted !== mode ? mode : undefined;
    const suspect = lastPlain || prompted === "off";
    prompted = mode;
    // A guide added to a running conversation's system prompt may not arrive: send it as a note too.
    const missed = mode !== "off" && guideMissed(ctx.sessionManager.getBranch() as BranchEntry[], NOTE_TYPE, suspect);
    const transition = promptTransition(event.systemPrompt, mode, told, pending, seen, lastPlain, missed);
    const added = mode === "off" ? undefined : deepenNote(shared.deepened.splice(0));
    const content = [transition.content, added].filter(text => text !== undefined).join(missed ? "\n\n" : " ") || undefined;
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
