// Which links omp's text renderer draws for a reply with a stretch. Each case runs in its own bun
// process, since a Tern pane (`TERN_PANE`) is read once when state.ts loads.
import { expect, test } from "bun:test";

const ROOT = `${import.meta.dir}/..`;

/** The reply `Say {{hi|hello there}}.` as drawn, in a Tern pane or not, with omp routing link picks here or not. */
async function drawn(tern: boolean, routed: boolean): Promise<string> {
	const script = `
		const { renderText } = await import(${JSON.stringify(`${ROOT}/src/render.ts`)});
		const { shared } = await import(${JSON.stringify(`${ROOT}/src/state.ts`)});
		shared.linkClicks = () => ${routed};
		const message = { timestamp: 1, role: "assistant", content: [] };
		process.stdout.write(renderText({ message, contentIndex: 0, text: "Say {{hi|hello there}}.", streaming: false }) ?? "");`;
	const env: Record<string, string | undefined> = { ...process.env };
	delete env.TERN_PANE;
	if (tern) env.TERN_PANE = "1";
	const proc = Bun.spawn([process.execPath, "-e", script], { env, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	if (code !== 0) throw new Error(err);
	return out;
}

test("a plain terminal draws cc-stretch: links where omp routes picks, else the long form", async () => {
	expect(await drawn(false, true)).toContain("](cc-stretch:open/1/0/");
	const open = await drawn(false, false);
	expect(open).toContain("hello there");
	expect(open).not.toContain("](");
});

test("a Tern pane whose omp is not drawn natively keeps the Tern plugin's links though omp routes picks", async () => {
	expect(await drawn(true, true)).toContain(`](https://cc-stretch.invalid/`);
});
