// Loads stretch.ts in the omp on PATH, headless (`--mode rpc`), with a throwaway HOME. Not a property:
// it guards fixes only a real omp can show. Skipped where omp is not installed.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OMP = Bun.which("omp");
const home = mkdtempSync(join(tmpdir(), "omp-stretch-omp-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const config = join(home, "renderers.yml");
writeFileSync(config, "extensionRenderers:\n  assistantText: true\n");

/** The `/stretch status` text, or why it never came: omp refused the extension or never registered `/stretch`. */
async function status(tern: boolean): Promise<string> {
	const env: Record<string, string | undefined> = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_RUNTIME_DIR: join(home, "run") };
	delete env.TERN_PANE;
	if (tern) env.TERN_PANE = "1";
	const omp = Bun.spawn(
		[OMP!, "--mode", "rpc", "--no-extensions", "-e", `${import.meta.dir}/../stretch.ts`, "--no-context-files", "--config", config],
		{ env, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
	);
	const lines = (async function* () {
		let buffered = "";
		for await (const chunk of omp.stdout.pipeThrough(new TextDecoderStream())) {
			buffered += chunk;
			const complete = buffered.split("\n");
			buffered = complete.pop()!;
			for (const line of complete) if (line.startsWith("{")) yield JSON.parse(line);
		}
	})();
	try {
		for await (const event of lines) {
			if (event.type === "available_commands_update") {
				// Without `/stretch`, the prompt would go to the model: stop here instead.
				if (!event.commands.some((c: { name: string }) => c.name === "stretch")) {
					omp.kill();
					return `no /stretch command: ${await new Response(omp.stderr).text()}`;
				}
				omp.stdin.write(`${JSON.stringify({ type: "prompt", message: "/stretch status" })}\n`);
				omp.stdin.flush();
			}
			if (event.type === "extension_ui_request" && event.method === "notify") return event.message;
		}
		return `omp exited: ${await new Response(omp.stderr).text()}`;
	} finally {
		omp.kill();
	}
}

describe.skipIf(!OMP)("in omp", () => {
	// 98ef5fb: omp 19.3 and later refuse an extension whose source names a removed pi-tui module;
	// a57cf94 and 83acd61: without omp's old AssistantMessageComponent patch, replies draw through omp's
	// text renderer, in Tern and in a plain terminal alike.
	for (const tern of [false, true]) {
		test(`omp loads stretch.ts and draws replies through its text renderer${tern ? " in Tern" : ""}`, async () => {
			expect(await status(tern)).toContain("Reply drawing: omp's text renderer");
		}, 30_000);
	}
});
