local websocket = require("firenvim-websocket")
local uv = vim.uv or vim.loop

local function close_server(server)
        if server ~= nil and not server:is_closing() then
                server:close()
        end
        -- Work around https://github.com/glacambre/firenvim/issues/49 Note:
        -- important to do this before nvim_command("qall") because it breaks
        uv.new_timer():start(1000, 100, (function() os.exit() end))
        vim.schedule(function()
                vim.api.nvim_command("qall!")
        end)
end

local function connection_handler(server, sock, token)
        local pipe = uv.new_pipe(false)
        local self_addr = vim.v.servername
        if self_addr == nil then
                self_addr = os.getenv("NVIM_LISTEN_ADDRESS")
        end
        uv.pipe_connect(pipe, self_addr, function(err)
                assert(not err, err)
        end)

        local header_parser = coroutine.create(websocket.parse_headers)
        coroutine.resume(header_parser, "")
        local request, headers = nil, nil

        local frame_decoder = coroutine.create(websocket.decode_frame)
        local init_ok, init_err = coroutine.resume(frame_decoder, nil)
        assert(init_ok, init_err)
        local decoded_frame = nil
        local payload_parts = {}
        local in_binary_message = false

        return function(err, chunk)
                assert(not err, err)
                if not chunk then
                        return close_server(server)
                end
                local ok
                if not headers then
                        ok, request, headers = coroutine.resume(header_parser, chunk)
                        assert(ok, request)
                        if not request then
                                -- Coroutine hasn't parsed the request
                                -- because it isn't complete yet
                                return
                        end
                        if not (string.match(request, "^GET /" .. token .. " HTTP/1.1\r\n$")
                                        and string.match(headers["Connection"] or "", "Upgrade")
                                        and string.match(headers["Upgrade"] or "", "websocket"))
                                then
                                -- Connection didn't give us the right
                                -- token, isn't a websocket request or
                                -- hasn't been made from a webextension
                                -- context: abort.
                                sock:close()
                                close_server(server)
                                return
                        end
                        sock:write(websocket.accept_connection(headers))
                        pipe:read_start(function(error, v)
                                assert(not error, error)
                                if v then
                                        sock:write(websocket.encode_frame(v))
                                end
                        end)
                        return
                end
                ok, decoded_frame = coroutine.resume(frame_decoder, chunk)
                assert(ok, decoded_frame)
                while decoded_frame ~= nil do
                        if decoded_frame.opcode == websocket.opcodes.binary then
                                if decoded_frame.fin then
                                        payload_parts = {}
                                        in_binary_message = false
                                        pipe:write(decoded_frame.payload)
                                else
                                        payload_parts = { decoded_frame.payload }
                                        in_binary_message = true
                                end
                        elseif decoded_frame.opcode == websocket.opcodes.continuation then
                                if in_binary_message then
                                        payload_parts[#payload_parts + 1] = decoded_frame.payload
                                        if decoded_frame.fin then
                                                pipe:write(table.concat(payload_parts))
                                                payload_parts = {}
                                                in_binary_message = false
                                        end
                                end
                        elseif decoded_frame.opcode == websocket.opcodes.ping then
                                sock:write(websocket.pong_frame(decoded_frame))
                        elseif decoded_frame.opcode == websocket.opcodes.close then
                                sock:write(websocket.close_frame(decoded_frame))
                                sock:close()
                                pipe:close()
                                close_server(server)
                                return
                        end
                        ok, decoded_frame = coroutine.resume(frame_decoder, "")
                        assert(ok, decoded_frame)
                end
        end
end

local function firenvim_start_server(token)
        local server = uv.new_tcp()
        server:nodelay(true)
        server:bind('127.0.0.1', 0)
        server:listen(128, function(err)
                assert(not err, err)
                local sock = uv.new_tcp()
                server:accept(sock)
                sock:read_start(connection_handler(server, sock, token))
        end)
        return server:getsockname().port
end

return {
        start_server = firenvim_start_server,
}
