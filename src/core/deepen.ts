// Deepen: a press on ✦ asks the model, outside the transcript, for more on one fully open stretch.
// Its answer is kept apart from the reply and spliced in as one more stretch, `{{✦|✦ answer}}`, at
// the end of that stretch's long form, so the keys of everything written before it never change.
import { endsInBlock, isLinkable, KEY_SEPARATOR, parse, type Segment, type Stretch, stretches, writeOpen } from "./parse";

export const DEEPEN = "✦";
/** A ✦ the model put before its answer: the splice adds its own. */
export const LEADING_DEEPEN = new RegExp(`^${DEEPEN}\\s*`);

/** An open stretch can be deepened once every stretch inside it is open too, so a press quotes what the reader sees. */
export function canDeepen(stretch: Stretch & { long: Segment[] }, isOpen: (key: string) => boolean): boolean {
  return stretches(stretch.long).every(s => !isLinkable(s) || isOpen(s.key));
}

/** Longest answer kept; a longer one is refused rather than cut mid-markup. */
const DEEPEN_MAX_CHARS = 2000;

export type DeepenAnswer = { key: string; text: string };

/** `text` with each answer spliced into the stretch it deepens; answers to answers go in after their parent. */
export function withAnswers(text: string, answers: readonly DeepenAnswer[]): string {
  let out = text;
  let left = [...answers];
  while (left.length > 0) {
    const all = stretches(parse(out));
    const ready = left.flatMap((answer, index) => {
      const at = all.find(s => s.key === answer.key && isLinkable(s))?.end;
      return at === undefined ? [] : [{ answer, at, index }];
    });
    if (ready.length === 0) break;
    // A sentence written without its `|` would take a spliced `{{✦|` pipe as its own: write it first, then look again.
    const bare = [...new Set(ready.flatMap(({ at }) => all.find(s => s.end === at)?.bare ?? []))].sort((a, b) => b - a);
    if (bare.length > 0) {
      for (const at of bare) out = `${out.slice(0, at)}|${out.slice(at)}`;
      continue;
    }
    // Last offset first, so splicing one never moves the next one's offset. Answers to the same
    // stretch share an offset: splice the later one first so the earlier one lands before it.
    for (const { answer, at } of ready.sort((a, b) => b.at - a.at || b.index - a.index)) {
      const before = out.slice(0, at);
      // After a fence or table row the answer needs its own paragraph, or it joins the block.
      const head = endsInBlock(before) ? `${before.trimEnd()}\n\n` : /\s$/.test(before) ? before : `${before} `;
      out = `${head}{{${DEEPEN}|${DEEPEN} ${answer.text}}}${out.slice(at)}`;
    }
    left = left.filter(answer => !ready.some(r => r.answer === answer));
  }
  return out;
}

/** The side question a ✦ press asks: `section` as the reader sees it, under its parents' short forms. */
export function deepenPrompt(section: string, parents: string[]): string {
  const under = parents.length === 0 ? "" : `\n\nIt sits under: ${parents.map(p => `"${p.trim()}"`).join(" › ")}.`;
  return `The reader pressed ✦ to ask for more depth on one part of your last reply. The part, as they see it:

<section>
${section.trim()}
</section>${under}

Write only the text that comes next inside that part: it must read on directly after the part's last word. One to three sentences in the stretchtext format of your replies, with stretches for further depth. Do not repeat the part, and add no preamble.`;
}

/** A checked ✦ answer: its text, the key of the stretch it became, and the stretches written inside it. */
export type Spliced = { text: string; key: string; nested: Stretch[] };

/**
 * The model's `reply` as an answer to the stretch `key` of `block` (which already holds `answers`),
 * or undefined when it is empty, too long, holds a fence, or would not stay inside its own stretch
 * once spliced in: a stray `}}`, an unclosed fence or a lone backtick pairing with later code would
 * otherwise close or swallow the stretches around it, and the answer is saved with the session. A
 * fence is refused outright: spliced after `✦ `, its lines pair differently in Markdown than here.
 */
export function spliceAnswer(block: string, answers: readonly DeepenAnswer[], key: string, reply: string): Spliced | undefined {
  const text = reply.trim().replace(LEADING_DEEPEN, "");
  if (text === "" || text.length > DEEPEN_MAX_CHARS || /```|~~~/.test(text)) return undefined;
  const before = new Map(stretches(parse(withAnswers(block, answers))).map(s => [s.key, s.isClosed]));
  const after = stretches(parse(withAnswers(block, [...answers, { key, text }])));
  if ([...before].some(([k, isClosed]) => after.find(s => s.key === k)?.isClosed !== isClosed)) return undefined;
  const prefix = key + KEY_SEPARATOR;
  const added = after.filter(s => !before.has(s.key));
  const own = added.find(s => s.short === DEEPEN && s.key.startsWith(prefix) && !s.key.slice(prefix.length).includes(KEY_SEPARATOR));
  const alone = parse(`${DEEPEN} ${text}`);
  if (own?.long === undefined || !own.isClosed || writeOpen(own.long) !== writeOpen(alone)) return undefined;
  if (added.length !== 1 + stretches(alone).length || added.some(s => !s.isClosed)) return undefined;
  return { text, key: own.key, nested: added.filter(s => s !== own) };
}

/** Marks a read note that reported ✦ answers: a rebuilt session counts only those as told. */
export const DEEPEN_REPORTED = "Stretchtext: the reader pressed ✦ for more depth";

/** The note that tells the model, on the next prompt, what it added outside the transcript. */
export function deepenNote(added: { section: string; text: string }[]): string | undefined {
  if (added.length === 0) return undefined;
  const tail = (section: string) => `…${section.trim().split(/\s+/).slice(-8).join(" ")}`;
  // Whole answers (spliceAnswer caps them): the note is the model's only copy.
  const each = added.map(a => `after "${tail(a.section)}" you added "${a.text}"`).join("; ");
  return `${DEEPEN_REPORTED}, and you answered outside the transcript: ${each}.`;
}
