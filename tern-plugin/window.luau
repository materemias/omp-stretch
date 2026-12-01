--!strict
-- Clicks on stretchtext links in omp replies (stretch.ts) never open a browser: each is dropped as a
-- file into the click directory of the omp process named in the URL, which grows or shrinks the
-- stretch in place. A link of a process that has exited is swallowed. When the clicked pane lives on a
-- remote host, the omp process's folder is on that machine: the plugin's host half there writes it.
--
-- URL: https://cc-stretch.invalid/<pid>/<open|close>/<timestamp>/<block>/<index>

local release = require("./release")

local seq = 0

-- Stretch links read as quiet, muted blue text: no underline, so real links keep theirs and stand
-- apart; a dotted underline shows on hover. « after an open one gets none. Tern's CSS engine has no
-- dotted text-decoration, so the dots are a bottom border, transparent until hover so the row never
-- moves. Tern underlines reply links per layout (reader: an inset box-shadow; console:
-- text-decoration), so each layout's rule, hover included, is overridden by a selector at least as
-- specific.
--
-- The color is omp's `mdExtensionLink`: the theme's value where Tern exposes it, else omp's derived
-- default, 45% `mdLink` and 55% `text` mixed in sRGB, so a stretch has one color in Tern and in a
-- plain terminal. Tern's text fallback is the theme's terminal foreground, as in omp.
tern.css(
	"links",
	[[
.md a[href*="cc-stretch.invalid/"][href*="/open/"],
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/open/"],
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/open/"] {
	box-shadow: none;
	text-decoration: none;
	border-bottom: 1.5px dotted transparent;
	color: var(--omp-mdExtensionLink, color-mix(in srgb, var(--omp-mdLink, var(--accent-ink)) 45%, var(--omp-text, var(--tv-fg, var(--t1)))));
}
.md a[href*="cc-stretch.invalid/"][href*="/open/"]:hover,
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/open/"]:hover,
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/open/"]:hover {
	box-shadow: none;
	text-decoration: none;
	border-bottom: 1.5px dotted rgb(from var(--accent) r g b/70%);
}
.md a[href*="cc-stretch.invalid/"][href*="/close/"],
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/close/"],
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/close/"],
.md a[href*="cc-stretch.invalid/"][href*="/close/"]:hover,
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/close/"]:hover,
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/close/"]:hover {
	box-shadow: none;
	text-decoration: none;
	opacity: 0.75;
}
.md a[href*="cc-stretch.invalid/"][href*="/deepen/"],
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/deepen/"],
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/deepen/"],
.md a[href*="cc-stretch.invalid/"][href*="/deepen/"]:hover,
.sf-chat-console .sf-md .md a[href*="cc-stretch.invalid/"][href*="/deepen/"]:hover,
.sf-chat-reader [data-role^='omp.assistant'] > .sf-md .md a[href*="cc-stretch.invalid/"][href*="/deepen/"]:hover {
	box-shadow: none;
	text-decoration: none;
	font-weight: bold;
}
]]
)

tern.route.link(function(link: LinkRequest, cx: WindowCx): RouteDecision?
	local pid, action = string.match(link.url, "^https://cc%-stretch%.invalid/(%d+)/(.+)$")
	if pid == nil or action == nil then
		return nil
	end
	-- The window's machine is not the omp process's when the clicked pane lives on a remote host; the
	-- host half's `click` block, opened there, writes the file instead (host.luau). A `block` decision
	-- opens it in a split beside the clicked pane, which flashes open and shut on every click, so it
	-- opens in an unfocused tab of the current session (the clicked pane's) and is parked at once.
	-- Where that host lacks the block, or the tab doesn't open, the `block` decision runs after all:
	-- Tern then toasts which host lacks it, and the click still goes through when only the tab failed.
	if cx.hosts:current().kind == "remote" then
		local launch = { block = "omp-stretch.click", args = { pid, action, release.current } }
		for _, info in cx.session:block_types() do
			if info.kind == launch.block then
				local pane = cx.layout:new_tab(launch, { focus = false })
				if pane then
					cx.layout:park(pane)
					return { handled = true }
				end
				break
			end
		end
		return launch
	end
	-- Same folder as clickRoot in stretch-core.ts (which says why) and host.luau: keep all three in lockstep.
	local root = "/tmp/omp-stretch-" .. (tern.getenv("USER") or "")
	for _, name in { "XDG_RUNTIME_DIR", "LOCALAPPDATA" } do
		local value = tern.getenv(name)
		if value and value ~= "" then
			root = value .. "/omp-stretch"
			break
		end
	end
	local dir = root .. "/" .. pid
	if tern.fs.exists(dir) then
		seq += 1
		tern.fs.write(string.format("%s/%d-%d.click", dir, math.floor(tern.now() * 1000), seq), action)
	end
	return { handled = true }
end)

-- Updates, only for a copy installed with `tern plugin install` (a window-only machine): a plugin
-- linked from an omp install has stretch.ts beside its folder, and omp's `/stretch update` relinks
-- it. At most once a day, across windows, ask GitHub for the latest release, and toast a newer one
-- once per version; the palette's "Update omp stretch" installs it, except on iOS, where plugins
-- come from the Files app and nothing runs a process.
local DAY_S = 24 * 60 * 60
local UPDATE_TITLE = "Update omp stretch"
local CAN_INSTALL = tern.runtime.os ~= "ios"

local function checkForUpdate()
	local current = release.current
	if current == nil then
		return
	end
	local now = os.time()
	local checked = tern.kv.get("updateCheckedAt")
	if type(checked) == "number" and now - checked < DAY_S then
		return
	end
	tern.kv.set("updateCheckedAt", now)
	tern.fetch("https://api.github.com/repos/materemias/omp-stretch/releases/latest", {
		headers = { Accept = "application/vnd.github+json", ["User-Agent"] = "omp-stretch" },
		timeout_ms = 10000,
	}, function(result: FetchResult, cx: WindowCx?)
		if result.status ~= 200 or cx == nil then
			return
		end
		local decoded, body = pcall(tern.json.decode, result.body)
		local tag = decoded and type(body) == "table" and body.tag_name or nil
		if type(tag) ~= "string" then
			return
		end
		local latest = string.gsub(tag, "^v", "")
		if not release.isNewer(latest, current) or tern.kv.get("updateNotified") == latest then
			return
		end
		tern.kv.set("updateNotified", latest)
		local how = if CAN_INSTALL then `Update: “{UPDATE_TITLE}” in the palette` else "Update it in Tern's plugins folder"
		cx:toast("info", `omp-stretch {latest} is out (you have {current})`, how)
	end)
end

--- The `tern` CLI: a window started from the desktop may lack it on its PATH, so where Tern installs it
--- comes first.
local function ternExe(): string
	local home = tern.getenv("HOME") or ""
	for _, path in {
		home .. "/.local/bin/tern",
		"/Applications/Tern.app/Contents/MacOS/tern",
		home .. "/Applications/Tern.app/Contents/MacOS/tern",
	} do
		if tern.fs.exists(path) then
			return path
		end
	end
	return "tern"
end

if not tern.fs.exists(tern.plugin.dir .. "/../stretch.ts") then
	-- Off the startup path, then daily for a window left open. Re-armed first, so a raising kv read
	-- does not end the chain.
	local function schedule(ms: number)
		tern.timer(ms, function()
			schedule(DAY_S * 1000)
			checkForUpdate()
		end)
	end
	schedule(10000)

	-- However this copy was updated (the palette command below, an install by hand), the first window
	-- to load the new release on this machine says so.
	local current = release.current
	local loaded = tern.kv.get("loadedVersion")
	if current and loaded ~= current then
		tern.kv.set("loadedVersion", current)
		if type(loaded) == "string" then
			tern.timer(0, function(cx: WindowCx?)
				if cx then
					cx:toast("success", `omp-stretch updated to {current}`, `It was {loaded}.`)
				end
			end)
		end
	end

	if CAN_INSTALL then
		tern.command({
			id = "update",
			title = UPDATE_TITLE,
			run = function(cx: WindowCx)
				cx:toast("info", "Updating omp-stretch…", "A newer release says so once it loads")
				-- A successful install reloads this plugin, whose next VM reports it (above); this callback
				-- only hears of a failure, when the old VM is still there.
				tern.process.run({ ternExe(), "plugin", "install", release.SOURCE, "--force" }, { timeout_ms = 120000 }, function(result: ProcessResult, done: WindowCx?)
					if done == nil or result.status == 0 then
						return
					end
					local why = if result.timed_out
						then "Timed out after 2 minutes"
						else string.match(result.stderr, "([^\n]+)\n*$")
							or string.match(result.stdout, "([^\n]+)\n*$")
							or `exit {result.status}`
					done:toast("error", "Updating omp-stretch failed", why)
				end)
			end,
		})
	end
end
