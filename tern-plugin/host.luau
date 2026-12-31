--!strict
-- The daemon half: block `click` drops one stretch click into the click directory of an omp process on
-- this machine, then ends. window.luau opens it on the clicked pane's host when that host is remote,
-- since only the daemon there can reach the omp process's runtime folder.
--
-- Args: <pid>, <action> (the URL path after the pid; see window.luau), and the window half's release
-- (absent from 0.9.1 and older windows).

local release = require("./release")

local seq = 0

--- Tells the clicking window, once per pair of releases, when its omp-stretch and this host's differ.
local function compareReleases(cx: BlockCx, window: string?)
	local host = release.current
	if host == nil or window == host then
		return
	end
	local notified = `mismatchNotified:{window or "old"}/{host}`
	if tern.kv.get(notified) then
		return
	end
	-- A toast cuts its second line at about 80 characters, so the advice stays short.
	local advice
	if window == nil then
		advice = "Update the window's Tern plugin: github.com/materemias/omp-stretch#updates"
	elseif release.isNewer(host, window) then
		advice = "Update the window: palette › Update omp stretch, or /stretch update"
	elseif not release.isNewer(window, host) then
		return
	elseif tern.fs.exists(tern.plugin.dir .. "/../stretch.ts") then
		-- Linked from omp's install, which `/stretch update` relinks.
		advice = "Update the host: /stretch update in omp there, then restart omp"
	else
		advice = "Update the host's Tern plugin: github.com/materemias/omp-stretch#updates"
	end
	cx:toast("info", `omp-stretch differs: this window {window or "0.9.1 or older"}, the remote host {host}`, advice)
	tern.kv.set(notified, true)
end

local function deliver(pid: string?, action: string?)
	if not (pid and action and string.match(pid, "^%d+$")) then
		return
	end
	-- Same folder as clickRoot in src/core/links.ts (which says why) and window.luau: keep all three in lockstep.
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
		local write = tern.fs.write(string.format("%s/%d-%d.click", dir, math.floor(tern.now() * 1000), seq), action)
		-- Tern before 1.0.8 returns nothing and raises on failure.
		if write then
			write:next(function(_, err)
				if err then
					tern.log.warn(`click not delivered: {err}`)
				end
			end)
		end
	end
end

tern.block.define("click", {
	init = function(cx: BlockCx, args: { string }, _saved: any)
		-- window.luau parks this block, and Tern leaves a block whose `init` raises open to read: a failed
		-- write would stay behind as a hidden pane. So it always ends, and the failure goes to Tern's log.
		local ok, err = pcall(deliver, args[1], args[2])
		if not ok then
			tern.log.warn(`click not delivered: {err}`)
		end
		ok, err = pcall(compareReleases, cx, args[3])
		if not ok then
			tern.log.warn(`release check failed: {err}`)
		end
		cx:exit(0)
		return {}
	end,
	view = function(_state: any, _cx: BlockCx): BlockView
		return { main = tern.ui.col({}) }
	end,
})
