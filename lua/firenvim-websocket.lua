if bit == nil then
        bit = require("bit")
end

local utils = require("firenvim-utils")

local unpack_fn = table.unpack or unpack

local opcodes = {
        continuation = 0,
        text = 1,
        binary = 2,
        close = 8,
        ping = 9,
        pong = 10,
}

local function read_u16_be(str, offset)
        local b1, b2 = string.byte(str, offset, offset + 1)
        return b1 * 256 + b2
end

local function read_u64_be(str, offset)
        local b1, b2, b3, b4, b5, b6, b7, b8 = string.byte(str, offset, offset + 7)
        return ((((((b1 * 256 + b2) * 256 + b3) * 256 + b4) * 256 + b5) * 256 + b6) * 256 + b7) * 256 + b8
end

local function ensure_bytes(buf, needed)
        if #buf >= needed then
                return buf
        end
        local parts = { buf }
        local total = #buf
        while total < needed do
                local chunk = coroutine.yield(nil)
                if #chunk > 0 then
                        parts[#parts + 1] = chunk
                        total = total + #chunk
                end
        end
        return table.concat(parts)
end

local function unmask_payload(frame, payload_start, payload_length, m1, m2, m3, m4)
        if payload_length == 0 then
                return ""
        end
        local mask = { m1, m2, m3, m4 }
        local chunks = {}
        local chunk_size = 4096
        local payload_end = payload_start + payload_length - 1
        local j = 1
        for base = payload_start, payload_end, chunk_size do
                local stop = math.min(base + chunk_size - 1, payload_end)
                local out = {}
                local idx = 0
                for i = base, stop do
                        idx = idx + 1
                        out[idx] = bit.bxor(string.byte(frame, i), mask[j])
                        j = (j % 4) + 1
                end
                chunks[#chunks + 1] = string.char(unpack_fn(out, 1, idx))
        end
        return table.concat(chunks)
end

-- The client's handshake is described here: https://tools.ietf.org/html/rfc6455#section-4.2.1
local function parse_headers()
        local headerend = nil
        local headerstring = ""
        -- Accumulate header lines until we have them all
        while headerend == nil do
                headerstring = headerstring .. coroutine.yield(nil, nil, nil)
                headerend = string.find(headerstring, "\r?\n\r?\n")
        end

        -- request is the first line of any HTTP request: `GET /file HTTP/1.1`
        local request = string.sub(headerstring, 1, string.find(headerstring, "\n"))
        -- rest is any data that might follow the actual HTTP request
        -- (GET+key/values). If I understand the spec correctly, it should be
        -- empty.
        local rest = string.sub(headerstring, headerend + 2)

        local keyvalues = string.sub(headerstring, string.len(request))
        local headerobj = {}
        for key, value in string.gmatch(keyvalues, "([^:]+) *: *([^\r\n]+)\r?\n") do
                headerobj[key] = value
        end
        return request, headerobj, rest
end

local function compute_key(key)
        return utils.base64(utils.sha1(key .. "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
end

-- The server's opening handshake is described here: https://tools.ietf.org/html/rfc6455#section-4.2.2
local function accept_connection(headers)
        return "HTTP/1.1 101 Switching Protocols\n" ..
        "Connection: Upgrade\r\n" ..
        "Sec-WebSocket-Accept: " .. compute_key(headers["Sec-WebSocket-Key"]) .. "\r\n" ..
        "Upgrade: websocket\r\n" ..
        "\r\n"
end

-- Frames are described here: https://tools.ietf.org/html/rfc6455#section-5.2
local function decode_frame()
        local frame = ""
        while true do
                local result = {}
                -- We need at least the first two bytes of header in order to
                -- start doing any kind of useful work:
                -- - One for the fin/rsv/opcode fields
                -- - One for the mask + payload length
                frame = ensure_bytes(frame, 2)

                local b1, b2 = string.byte(frame, 1, 2)
                result.fin = bit.band(bit.rshift(b1, 7), 1) == 1
                result.rsv1 = bit.band(bit.rshift(b1, 6), 1) == 1
                result.rsv2 = bit.band(bit.rshift(b1, 5), 1) == 1
                result.rsv3 = bit.band(bit.rshift(b1, 4), 1) == 1
                result.opcode = bit.band(b1, 15)

                result.mask = bit.rshift(b2, 7) == 1
                result.payload_length = bit.band(b2, 127)
                local current_byte = 3

                if result.payload_length == 126 then
                        -- Payload length is on the next two bytes, make sure
                        -- they're present
                        frame = ensure_bytes(frame, current_byte + 1)
                        result.payload_length = read_u16_be(frame, current_byte)
                        current_byte = current_byte + 2
                elseif result.payload_length == 127 then
                        -- Payload length is on the next eight bytes, make sure
                        -- they're present
                        frame = ensure_bytes(frame, current_byte + 7)
                        result.payload_length = read_u64_be(frame, current_byte)
                        current_byte = current_byte + 8
                end

                local mask_len = result.mask and 4 or 0
                frame = ensure_bytes(frame, current_byte + mask_len + result.payload_length - 1)

                if result.mask then
                        local m1, m2, m3, m4 = string.byte(frame, current_byte, current_byte + 3)
                        result.masking_key = string.sub(frame, current_byte, current_byte + 3)
                        current_byte = current_byte + 4
                        result.payload = unmask_payload(frame, current_byte, result.payload_length, m1, m2, m3, m4)
                else
                        result.payload = result.payload_length == 0 and ""
                                or string.sub(frame, current_byte, current_byte + result.payload_length - 1)
                end

                current_byte = current_byte + result.payload_length
                local rest = string.sub(frame, current_byte)
                local next_chunk = coroutine.yield(result)
                if #rest == 0 then
                        frame = next_chunk
                elseif #next_chunk == 0 then
                        frame = rest
                else
                        frame = rest .. next_chunk
                end
        end
end

-- The format is the same as the client's (
-- https://tools.ietf.org/html/rfc6455#section-5.2 ), except we don't need to
-- mask the data.
local function encode_frame(data)
        -- 130: 10000010
        -- Fin: 1
        -- RSV{1,2,3}: 0
        -- Opcode: 2 (binary frame)
        local header = string.char(130)
        local len
        if string.len(data) < 126 then
                len = string.char(string.len(data))
        elseif string.len(data) < 65536 then
                len = string.char(126) .. utils.to_16_bits_str(string.len(data))
        else
                len = string.char(127) .. utils.to_64_bits_str(string.len(data))
        end
        return  header .. len .. data
end

local function pong_frame(decoded_frame)
        -- 137: 10001010
        -- Fin: 1
        -- RSV{1,2,3}: 0
        -- Opcode: 0xA (pong)
        return string.char(138) .. decoded_frame.payload_length .. decoded_frame.payload_data
end

local function close_frame()
        local frame = encode_frame("")
        return string.char(136) .. string.sub(frame, 2)
end

return {
        accept_connection = accept_connection,
        close_frame = close_frame,
        decode_frame = decode_frame,
        encode_frame = encode_frame,
        opcodes = opcodes,
        parse_headers = parse_headers,
        pong_frame = pong_frame,
}
