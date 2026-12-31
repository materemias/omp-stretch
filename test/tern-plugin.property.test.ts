// Property tests for the Tern plugin (tern-plugin/*.luau), run by the `luau` CLI against a fake `tern`
// API in tern-plugin.harness.luau. Skipped where `luau` is not on PATH.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { clickRoot } from "../stretch-core.ts";

const LUAU = Bun.which("luau");
const PLUGIN = `${import.meta.dir}/../tern-plugin`;
const VERSION = /\nversion = "([^"]+)"/.exec(readFileSync(`${PLUGIN}/plugin.toml`, "utf8"))![1]!;

/** A Luau literal for `value`: strings, numbers, booleans, arrays and records, undefined fields left out. */
function luau(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value !== "object" || value === null) return String(value);
	if (Array.isArray(value)) return `{${value.map(luau).join(", ")}}`;
	const fields = Object.entries(value).filter(([, v]) => v !== undefined);
	return `{${fields.map(([k, v]) => `[${JSON.stringify(k)}] = ${luau(v)}`).join(", ")}}`;
}

/** `text` as a Luau long string whose brackets it does not contain. */
function longString(text: string): string {
	let level = "";
	while (text.includes(`]${level}]`)) level += "=";
	return `[${level}[\n${text}]${level}]`;
}

const SOURCES = `local SOURCES = {${["window", "host", "release"]
	.map((name) => `${name} = ${longString(readFileSync(`${PLUGIN}/${name}.luau`, "utf8"))}`)
	.join(", ")}, toml = ${longString(readFileSync(`${PLUGIN}/plugin.toml`, "utf8"))}}\n`;
const HARNESS = readFileSync(`${import.meta.dir}/tern-plugin.harness.luau`, "utf8");

type Seen = {
	decision?: { handled?: boolean; block?: string; args?: string[] };
	writes: { path: string; data: string }[];
	tabs: { block: string; args: string[]; focus: boolean }[];
	parks: string[];
	warns: string[];
	raised: string[];
	exits: number[];
	css: string[];
};

const scratch = mkdtempSync(join(tmpdir(), "omp-stretch-luau-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** What the plugin half `CASE.half` does with `CASE`. The `luau` CLI reads programs from files only. */
function run(testCase: Record<string, unknown>): Seen {
	const program = join(scratch, "case.luau");
	writeFileSync(program, `${SOURCES}local CASE = ${luau(testCase)}\n${HARNESS}`);
	const out = Bun.spawnSync([LUAU!, program]);
	if (out.exitCode !== 0) throw new Error(out.stderr.toString() || out.stdout.toString());
	return JSON.parse(out.stdout.toString());
}

const word = fc.stringMatching(/^[a-z]{2,6}$/);
const pid = fc.integer({ min: 1, max: 4_000_000 }).map(String);
const action = fc
	.tuple(fc.constantFrom("open", "close", "deepen"), fc.nat(), fc.nat({ max: 9 }), fc.nat({ max: 9 }))
	.map(([op, timestamp, block, index]) => `${op}/${timestamp}/${block}/${index}`);
const unsetOrEmpty = <T>(path: fc.Arbitrary<T>) => fc.option(fc.oneof(fc.constant(""), path), { nil: undefined });
const env = fc.record({
	XDG_RUNTIME_DIR: unsetOrEmpty(fc.nat({ max: 2000 }).map((n) => `/run/user/${n}`)),
	LOCALAPPDATA: unsetOrEmpty(fc.tuple(fc.constantFrom("C", "D"), word).map(([d, u]) => `${d}:\\Users\\${u}\\AppData\\Local`)),
	USER: fc.option(word, { nil: undefined }),
});

describe.skipIf(!LUAU)("tern plugin", () => {
	// ffa2dd7: a click in a remote host's pane goes to that host's daemon, which can reach the omp process;
	// 41f7edd: there it opens in an unfocused tab, parked at once, so the layout stays still, and falls back
	// to a `block` decision, which Tern toasts about, where the host lacks the block or the tab does not open;
	// 0afc948: a local click lands in the same folder stretch-core's clickRoot names, on any drive.
	test("a click is delivered to the machine of the pane it came from, leaving the layout as it was", () => {
		const click = fc.record({
			pid,
			action,
			hostKind: fc.constantFrom("local", "remote"),
			hasBlock: fc.boolean(),
			tabOpens: fc.boolean(),
			env,
			dirExists: fc.boolean(),
		});
		fc.assert(
			fc.property(click, ({ pid, action, hostKind, hasBlock, tabOpens, env, dirExists }) => {
				const dir = `${clickRoot(env)}/${pid}`;
				const seen = run({
					half: "window",
					url: `https://cc-stretch.invalid/${pid}/${action}`,
					hostKind,
					blockTypes: hasBlock ? ["other.block", "omp-stretch.click"] : ["other.block"],
					tabOpens,
					env,
					existing: dirExists ? [dir] : [],
				});
				const launch = { block: "omp-stretch.click", args: [pid, action, VERSION] };
				if (hostKind === "local") {
					expect(seen.decision).toEqual({ handled: true });
					expect(seen.writes).toEqual(dirExists ? [{ path: `${dir}/1500-1.click`, data: action }] : []);
					expect(seen.tabs).toEqual([]);
					return;
				}
				expect(seen.writes).toEqual([]);
				expect(seen.tabs).toEqual(hasBlock ? [{ ...launch, focus: false }] : []);
				expect(seen.parks).toEqual(hasBlock && tabOpens ? ["pane-1"] : []);
				expect(seen.decision).toEqual(hasBlock && tabOpens ? { handled: true } : launch);
			}),
			{ numRuns: 60 },
		);
	});

	test("a link that is not a stretch is left to Tern", () => {
		const url = fc.oneof(
			word.map((w) => `https://example.com/${w}`),
			fc.tuple(word, action).map(([w, a]) => `https://cc-stretch.invalid/${w}/${a}`),
			pid.map((p) => `https://cc-stretch.invalid/${p}`),
		);
		fc.assert(
			fc.property(url, fc.constantFrom("local", "remote"), (url, hostKind) => {
				const seen = run({ half: "window", url, hostKind, blockTypes: ["omp-stretch.click"], tabOpens: true, env: {}, existing: [] });
				expect(seen.decision).toBeUndefined();
				expect([seen.writes, seen.tabs]).toEqual([[], []]);
			}),
			{ numRuns: 20 },
		);
	});

	test("a local click whose write fails off-thread raises, so Tern shows it", () => {
		const local = { half: "window", url: "https://cc-stretch.invalid/7/open/1/0/0", hostKind: "local", blockTypes: [], tabOpens: true, env: {} };
		const existing = [`${clickRoot({})}/7`];
		expect(run({ ...local, existing, asyncWrites: true, writeFails: true }).raised).toEqual(["click not delivered: disk full"]);
		expect(run({ ...local, existing, asyncWrites: true }).raised).toEqual([]);
	});

	// 41f7edd: the host's click block is parked as soon as it opens, so it must always end, or a failed write
	// stays behind as a hidden pane; 0afc948: it writes where clickRoot says, as the window half does.
	test("the host's click block always ends, delivering a valid click where clickRoot says", () => {
		const block = fc.record({
			pid: fc.oneof(pid, word, fc.constant("")),
			action,
			window: fc.option(fc.constantFrom(VERSION, "0.9.1", "9.0.0"), { nil: undefined }),
			env,
			dirExists: fc.boolean(),
			writeFails: fc.boolean(),
			asyncWrites: fc.boolean(),
			kvFails: fc.boolean(),
		});
		fc.assert(
			fc.property(block, ({ pid, action, window, env, dirExists, writeFails, asyncWrites, kvFails }) => {
				const dir = `${clickRoot(env)}/${pid}`;
				const args = window === undefined ? [pid, action] : [pid, action, window];
				const seen = run({ half: "host", args, env, existing: dirExists ? [dir] : [], writeFails, asyncWrites, kvFails });
				expect(seen.exits).toEqual([0]);
				const delivers = /^\d+$/.test(pid) && dirExists;
				expect(seen.writes).toEqual(delivers && !writeFails ? [{ path: `${dir}/1500-1.click`, data: action }] : []);
				if (delivers && writeFails) expect(seen.warns.some((w) => w.includes("click not delivered"))).toBe(true);
			}),
			{ numRuns: 60 },
		);
	});

	// 3ea7a25: Tern's phone reader underlines links with a gradient background image under a rule of
	// specificity (0,7,2); every stretch link's style must clear it, and the console's and reader's underlines.
	test("every stretch link clears all three of Tern's underlines on the phone", () => {
		const css = run({ half: "window", url: "", hostKind: "local", blockTypes: [], tabOpens: false, env: {}, existing: [] }).css.join("\n");
		const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selectors, body]) => ({
			selectors: selectors!.split(",").map((s) => s.trim()),
			clears: (property: string) => new RegExp(`(^|;|\\s)${property}:\\s*none\\s*(;|$)`).test(body!.trim()),
		}));
		const href = fc
			.tuple(pid, action)
			.map(([p, a]) => `https://cc-stretch.invalid/${p}/${a}`);
		fc.assert(
			fc.property(href, (href) => {
				const winning = rules.filter(
					(rule) =>
						["box-shadow", "text-decoration", "background-image"].every(rule.clears) &&
						rule.selectors.some((s) => s.startsWith("html.tn-phone ") && linkMatches(s, href) && beats(specificity(s), [0, 7, 2])),
				);
				expect(winning).not.toHaveLength(0);
			}),
			{ numRuns: 30 },
		);
	});
});

/** Whether the selector's last compound, an `a` with `href*=` filters, matches a link to `href`. */
function linkMatches(selector: string, href: string): boolean {
	const last = selector.split(/\s+|>/).filter(Boolean).at(-1)!;
	if (!/^a(\[|$)/.test(last) || last.includes(":")) return false;
	return [...last.matchAll(/\[href\*="([^"]*)"\]/g)].every(([, part]) => href.includes(part!));
}

/** CSS specificity: ids, then classes, attributes and pseudo-classes, then type selectors. */
function specificity(selector: string): [number, number, number] {
	const attributes = selector.match(/\[[^\]]*\]/g)?.length ?? 0;
	const rest = selector.replace(/\[[^\]]*\]/g, "");
	const ids = rest.match(/#[\w-]+/g)?.length ?? 0;
	const classes = (rest.match(/\.[\w-]+/g)?.length ?? 0) + (rest.match(/:[\w-]+/g)?.length ?? 0);
	const types = rest
		.split(/[\s>+~]+/)
		.filter((compound) => /^[a-z]/i.test(compound)).length;
	return [ids, classes + attributes, types];
}

const beats = (a: number[], b: number[]) => a[0]! !== b[0]! ? a[0]! > b[0]! : a[1]! !== b[1]! ? a[1]! > b[1]! : a[2]! > b[2]!;
