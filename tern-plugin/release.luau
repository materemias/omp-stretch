--!strict
-- This copy's release, shared by both halves: each half reads its own machine's copy, so a window
-- half and a remote host's half can differ.

local function parse(text: string): { number }?
	local a, b, c = string.match(text, "^v?(%d+)%.(%d+)%.(%d+)$")
	if a == nil then
		return nil
	end
	return { tonumber(a) :: number, tonumber(b) :: number, tonumber(c) :: number }
end

local ok, manifest = pcall(tern.fs.read, tern.plugin.dir .. "/plugin.toml")

return {
	--- The manifest's `version`; nil when it can't be read.
	current = if ok then string.match(manifest, '\nversion = "([^"]+)"') else nil,

	--- Whether release `a` is newer than `b`; false when either isn't `X.Y.Z`.
	isNewer = function(a: string, b: string): boolean
		local x, y = parse(a), parse(b)
		if x == nil or y == nil then
			return false
		end
		for i = 1, 3 do
			if x[i] ~= y[i] then
				return x[i] > y[i]
			end
		end
		return false
	end,

	--- The Tern plugin's install source.
	SOURCE = "github.com/materemias/omp-stretch/tern-plugin",
}
