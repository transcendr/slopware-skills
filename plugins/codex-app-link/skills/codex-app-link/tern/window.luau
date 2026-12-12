-- Only address the native Codex ACP surface. A pane may have returned to a shell.
local function field(cx, pane, root)
    local tree = cx.session:surface(pane, {root = root})
    if not tree or not tree.surface or tree.surface.id ~= "acp" or tree.surface.title ~= "Codex" then
        return nil
    end
    return tree.main
end

local function dispatch(cx, req)
    local agents = cx.agents:list()
    local inputId = "dock.composer.line.input"
    if req.op == "list" then
        local panes = {}
        for _, agent in agents do
            if agent.state ~= "exited" and field(cx, agent.pane, inputId) then
                table.insert(panes, agent.pane)
            end
        end
        return {panes = panes}
    end

    local pane = req.pane
    local state
    for _, agent in agents do
        if agent.pane == pane then state = agent.state end
    end
    local input = field(cx, pane, inputId)
    if not input or not state or state == "exited" then return {error = "tern-pane-gone"} end
    if state == "waiting_input" then return {error = "tern-waiting-for-input"} end
    local active = req.op == "steer" or req.op == "interrupt"
    if active and state ~= "working" then return {error = "thread-not-active"} end
    if not active and state ~= "idle" then return {error = "thread-busy"} end
    if req.op == "interrupt" then
        local stop = field(cx, pane, "dock.hud.working.stop")
        if not stop or not stop.p.actions or not stop.p.actions.click then return {error = "thread-not-active"} end
        cx.session:event(pane, {sf = "acp", ev = "action", id = stop.id, act = stop.p.actions.click})
    else
        local props = input.p
        local attachments = field(cx, pane, "dock.composer.chips")
        local layer = field(cx, pane, "layer")
        if input.k ~= "editor" or not props.sendable or props.readonly or props.disabled or props.hidden
            or (layer and layer.c and #layer.c > 0) then return {error = "tern-composer-busy"} end
        if props.text ~= "" or not attachments or not attachments.p.hidden
            or (attachments.c and #attachments.c > 0) then return {error = "tern-draft-present"} end
        local text = if req.op == "compact" then "/compact" else req.text
        cx.session:event(pane, {sf = "acp", ev = "send", id = input.id, text = text})
    end
    return {submitted = true}
end

local child
child = tern.process.spawn({"node", tern.plugin.dir .. "/bridge.mjs"}, {
    stdout = function(line, cx)
        local req = tern.json.decode(line)
        local ok, response = pcall(dispatch, cx, req)
        if not ok then response = {error = "tern-surface-unavailable"} end
        response.id = req.id
        child:write(tern.json.encode(response) .. "\n")
    end,
    stderr = function(line) tern.log.warn(line) end,
})
tern.on("unload", function() child:close_stdin() end)
