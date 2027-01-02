// Stretchtext for omp: pure parsing, growth and layout, no omp imports.
// parse/grow/GUIDE are ported from pro-vi/cc-stretch (MIT, https://github.com/pro-vi/cc-stretch).
//
// tern-awui bundles this file as `omp-stretch/stretch-core`: test/contract.test.ts holds what it relies on.
// The code lives in src/core/; this file names what the package exports from it.
export { guideFor, type Level, type Mode } from "./src/core/guide";
export {
  codeSpanEnd,
  isLinkable,
  isOpenable,
  KEY_SEPARATOR,
  parse,
  type Segment,
  type Stretch,
  streamingView,
  stretches,
  writeOpen,
} from "./src/core/parse";
export { grow, lengthOf } from "./src/core/grow";
export {
  type Click,
  clickRoot,
  type DeepenProgress,
  LINK_SCHEME,
  type LinkOp,
  type LinkView,
  linkedMarkdown,
  parseClick,
  TWINKLE_MS,
} from "./src/core/links";
export {
  canDeepen,
  DEEPEN,
  DEEPEN_REPORTED,
  type DeepenAnswer,
  deepenNote,
  deepenPrompt,
  type Spliced,
  spliceAnswer,
  withAnswers,
} from "./src/core/deepen";
export { type BranchEntry, guideMissed, isPlainReply, notedMode, PLAIN_REMINDER, promptTransition, readNote } from "./src/core/notes";
