"""Interactive terminal WebSocket. Target and transport policy come exclusively from inventory."""
import asyncio
import json

from aiohttp import web, WSMsgType


class BadTerminalMessage(ValueError):
    pass


def _object(message):
    if message.type != WSMsgType.TEXT:
        raise BadTerminalMessage("Expected a terminal control message.")
    try:
        obj = json.loads(message.data)
    except (ValueError, RecursionError):
        obj = None
    if not isinstance(obj, dict):
        raise BadTerminalMessage("Invalid terminal control message.")
    return obj


def _size(obj):
    cols, rows = obj.get("cols"), obj.get("rows")
    if type(cols) is not int or type(rows) is not int or not (2 <= cols <= 500 and 1 <= rows <= 250):
        raise BadTerminalMessage("Invalid terminal dimensions.")
    return cols, rows


def _opening(message, protocol):
    obj = _object(message)
    keys = {"type", "cols", "rows"}
    if protocol == "ssh":
        keys |= {"username", "password"}
    if obj.get("type") != "open" or set(obj) != keys:
        raise BadTerminalMessage("Invalid terminal opening request.")
    cols, rows = _size(obj)
    username, password = obj.get("username"), obj.get("password")
    if protocol == "ssh" and (not isinstance(username, str) or not username.strip() or len(username) > 255
                              or not isinstance(password, str) or len(password) > 4096):
        raise BadTerminalMessage("Enter a device username and password.")
    return {"username": username, "password": password, "cols": cols, "rows": rows}


class TerminalBroker:
    def __init__(self, collector, access, opener=None):
        self.collector = collector
        self.access = access
        self.opener = opener
        self.active = set()

    async def shutdown(self, app):
        await asyncio.gather(*(ws.close(code=1001) for ws in list(self.active)), return_exceptions=True)

    async def handle(self, request):
        origin = request.headers.get("Origin", "")
        if not origin or origin.casefold() != self.access.request_origin(request):
            raise web.HTTPForbidden(text="A same-origin browser session is required.")
        device, protocol = request.match_info["device"], request.match_info["protocol"]
        port = self.access.ports.get(device, {}).get(protocol)
        if device not in self.collector.nodes or port is None:
            raise web.HTTPNotFound(text="This access method is unavailable for this device.")
        if len(self.active) >= self.access.max_sessions:
            raise web.HTTPServiceUnavailable(text="All terminal sessions are in use.")
        ws = web.WebSocketResponse(max_msg_size=32*1024, heartbeat=30, compress=False)
        self.active.add(ws)
        try:
            await ws.prepare(request)
            first = await asyncio.wait_for(ws.receive(), timeout=20)
            if first.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.ERROR):
                return ws
            opening = _opening(first, protocol)
            del first
            if device not in self.collector.nodes:
                raise BadTerminalMessage("The device is no longer in the discovered inventory.")
            await self._session(ws, device, protocol, port, opening)
            if not ws.closed:
                await ws.send_json({"type":"closed"})
        except Exception as error:
            if not ws.prepared:
                raise
            if isinstance(error, BadTerminalMessage):
                message = str(error)
            elif isinstance(error, TimeoutError):
                message = "The terminal connection timed out."
            elif isinstance(error, ImportError):
                message = "The terminal transport is not installed on the VisualNMS host."
            else:
                from inband_transport import public_error
                message = public_error(error)
            if not ws.closed:
                try:
                    await ws.send_json({"type":"error","message":message})
                except ConnectionError:
                    pass
        finally:
            self.active.discard(ws)
            if ws.prepared:
                await ws.close()
        return ws

    async def _session(self, ws, device, protocol, port, opening):
        terminal = None
        size = (opening["cols"], opening["rows"])
        if self.opener is None:
            from inband_transport import open_terminal as opener
        else:
            opener = self.opener

        async def output():
            nonlocal terminal
            try:
                async with asyncio.timeout(25):
                    terminal = await opener(host=device, port=port, protocol=protocol,
                        known_hosts=self.access.known_hosts, jump=self.access.jump, **opening)
            finally:
                opening.clear()
            await terminal.resize(*size)
            await ws.send_json({"type":"ready"})
            while True:
                data = await terminal.read()
                if not data:
                    return
                await ws.send_bytes(data)

        async def input_stream():
            nonlocal size
            async for msg in ws:
                if msg.type == WSMsgType.BINARY and terminal is not None:
                    await terminal.write(msg.data)
                elif msg.type == WSMsgType.TEXT:
                    control = _object(msg)
                    if set(control) != {"type", "cols", "rows"} or control["type"] != "resize":
                        raise BadTerminalMessage("Unsupported terminal control message.")
                    size = _size(control)
                    if terminal is not None:
                        await terminal.resize(*size)
                elif msg.type == WSMsgType.ERROR:
                    return
                else:
                    raise BadTerminalMessage("Wait for the terminal to connect before typing.")

        tasks = [asyncio.create_task(output()), asyncio.create_task(input_stream())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            opening.clear()
            if terminal is not None:
                await terminal.close()
