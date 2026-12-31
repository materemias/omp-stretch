-- Runs the Tern plugin's halves against a fake `tern` API, for tern-plugin.property.test.ts. The test
-- prepends `SOURCES` (window.luau, host.luau, release.luau and plugin.toml as text) and `CASE`, then
-- reads the JSON line this prints: what the plugin decided, wrote, opened, parked, logged and styled.

local function encode(value: any): string
	local kind = type(value)
	if kind == "nil" then
		return "null"
	elseif kind == "boolean" or kind == "number" then
		return tostring(value)
	elseif kind == "string" then
		return '"' .. string.gsub(value, '[%c"\\]', function(c)
			return string.format("\\u%04x", string.byte(c))
		end) .. '"'
	end
	if #value > 0 or next(value) == nil then
		local items = {}
		for _, item in value do
			table.insert(items, encode(item))
		end
		return "[" .. table.concat(items, ",") .. "]"
	end
	local fields = {}
	for key, item in value do
		table.insert(fields, encode(tostring(key)) .. ":" .. encode(item))
	end
	return "{" .. table.concat(fields, ",") .. "}"
end

local seen = { writes = {}, tabs = {}, parks = {}, warns = {}, exits = {}, css = {}, raised = {} }
-- Callbacks of settled awaitables, run once the handler has returned, as Tern does.
local settled = {}
local routes = {}
local blocks = {}
local existing = {}
for _, path in CASE.existing do
	existing[path] = true
end

local tern = {
	css = function(name: string, text: string)
		table.insert(seen.css, text)
	end,
	route = { link = function(fn)
		table.insert(routes, fn)
	end },
	block = { define = function(id: string, spec)
		blocks[id] = spec
	end },
	getenv = function(name: string): string?
		return CASE.env[name]
	end,
	fs = {
		exists = function(path: string): boolean
			return existing[path] == true
		end,
		-- Tern 1.0.8 returns an awaitable and reports a failure there; older ones return nothing and raise.
		write = function(path: string, data: string): any
			if CASE.writeFails and not CASE.asyncWrites then
				error("disk full")
			end
			if not CASE.writeFails then
				table.insert(seen.writes, { path = path, data = data })
			end
			if not CASE.asyncWrites then
				return nil
			end
			return { next = function(_self, fn)
				table.insert(settled, function()
					fn(nil, if CASE.writeFails then "disk full" else nil)
				end)
			end }
		end,
		read = function(path: string): string
			if path == "/plugin/plugin.toml" then
				return SOURCES.toml
			end
			error("no such file: " .. path)
		end,
	},
	now = function(): number
		return 1.5
	end,
	kv = {
		get = function(_key: string)
			if CASE.kvFails then
				error("kv down")
			end
			return nil
		end,
		set = function(_key: string, _value: any) end,
	},
	log = { warn = function(message: string)
		table.insert(seen.warns, message)
	end },
	plugin = { dir = "/plugin" },
	runtime = { os = "linux" },
	timer = function() end,
	command = function() end,
	fetch = function() end,
	process = { run = function() end },
	ui = { col = function(children)
		return children
	end },
}

local function load(name: string): any
	local chunk = assert(loadstring(SOURCES[name], name))
	setfenv(chunk, setmetatable({ tern = tern, require = function(path: string)
		return load(string.match(path, "^%./(.+)$") :: string)
	end }, { __index = getfenv(0) }))
	return chunk()
end

if CASE.half == "window" then
	load("window")
	local cx = {
		hosts = { current = function(_self)
			return { kind = CASE.hostKind }
		end },
		session = { block_types = function(_self)
			local types = {}
			for _, kind in CASE.blockTypes do
				table.insert(types, { kind = kind })
			end
			return types
		end },
		layout = {
			new_tab = function(_self, launch, opts)
				table.insert(seen.tabs, { block = launch.block, args = launch.args, focus = opts.focus })
				return if CASE.tabOpens then "pane-1" else nil
			end,
			park = function(_self, pane)
				table.insert(seen.parks, pane)
			end,
		},
	}
	seen.decision = routes[1]({ url = CASE.url }, cx)
else
	load("host")
	local cx = {
		exit = function(_self, code: number)
			table.insert(seen.exits, code)
		end,
		toast = function() end,
	}
	blocks.click.init(cx, CASE.args, nil)
end
for _, fn in settled do
	local ok, err = pcall(fn)
	if not ok then
		table.insert(seen.raised, err)
	end
end

print(encode(seen))
