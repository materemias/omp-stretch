import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { LINK_SCHEME, type LinkView, linkedMarkdown, parse, type Segment, streamingView, stretches, writeOpen } from "../stretch-core.ts";
import { type BlockId, CLICKABLE, openKeys, pickable, renderedBlocks, running, shared, spliced } from "./state.ts";

const HREF = `https://cc-stretch.invalid/${process.pid}/`;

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
 * omp's assistant text renderer: short forms while streaming, then links (of the scheme this
 * extension claimed wherever omp routes their picks here, a Tern with the `links` feature included,
 * else to cc-stretch.invalid for the Tern plugin), or long forms with stretches off or where no
 * pick can land.
 */
export const renderText: TextRenderer = ({ message, contentIndex, text, streaming }) => {
  noteDrawn(message.timestamp);
  if (!text.includes("{{")) return undefined;
  const id: BlockId = `${message.timestamp}.${contentIndex}`;
  const parts = parse(streaming ? text : spliced(id, text));
  if (stretches(parts).length === 0) return undefined;
  if (streaming) return streamingView(parts);
  renderedBlocks.set(id, text);
  const routed = pickable();
  if (shared.mode === "off" || (!CLICKABLE && !routed)) return writeOpen(parts);
  const prefix = routed ? `${LINK_SCHEME}:` : HREF;
  return drawLinks(parts, id, (op, index) => `${prefix}${op}/${message.timestamp}/${contentIndex}/${index}`);
};
