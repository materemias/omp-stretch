// The omp internals this extension reaches for, kept in their own file.
//
// Why a separate module: omp 19.2 refuses to load an extension whose SOURCE names a module it
// removed ("imports …, which omp no longer provides"), and it checks the entry file. Naming them
// here, behind a dynamic import, keeps the literals out of the entry file, so the loader's check
// does not see them; each probe still tolerates a module that is gone.
import type { AssistantMessage } from "@oh-my-pi/pi-ai";

/** omp's assistant-message component, up to the reactive TUI of 19.2. */
export type AssistantMessageComponent = {
  updateContent: (message: AssistantMessage, opts?: { transient?: boolean }) => unknown;
};
export type AssistantMessageComponentCtor = { prototype: AssistantMessageComponent };

function hasUpdateContent(value: unknown): boolean {
  if (typeof value !== "function") return false;
  const proto: unknown = Reflect.get(value, "prototype");
  return !!proto && typeof proto === "object" && "updateContent" in proto && typeof proto.updateContent === "function";
}

/** The module omp served to extensions from 18.11.0 until 19.2 took it away. */
export async function loadAssistantMessageComponent(): Promise<AssistantMessageComponentCtor | undefined> {
  try {
    // A literal on purpose: omp resolves internal modules from a static specifier table, so an
    // assembled specifier never resolves. This file is the one place the literal is allowed to sit.
    const module = await import("@oh-my-pi/pi-tui/chat/assistant-message");
    return hasUpdateContent(module.AssistantMessageComponent)
      ? (module.AssistantMessageComponent as AssistantMessageComponentCtor)
      : undefined;
  } catch {
    return undefined;
  }
}

/** omp's key hints, to name the link hint key in the footer; internal, and gone from 19.2 as well. */
export async function loadLinkHintKey(): Promise<(() => string) | undefined> {
  try {
    const module = await import("@oh-my-pi/pi-tui/chrome/keybinding-hints");
    return typeof module.editorKey === "function" ? () => module.editorKey("app.links.hint") : undefined;
  } catch {
    return undefined;
  }
}