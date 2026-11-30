#!/usr/bin/env python3
"""Loopback HTTP/WebSocket service for a fixed SNMP lab."""
import argparse
import asyncio
from contextlib import suppress
import json
import logging
import os
from pathlib import Path
import shutil
from aiohttp import web, WSMsgType
from collector import Collector, SNMP, parse_inventory
from device_access import AccessSettings
from terminal_ws import TerminalBroker

WEB = Path(__file__).resolve().parent / "web"


def create_app(collector, access, opener=None, *, web_root=WEB):
    @web.middleware
    async def trusted_host(request, handler):
        try:
            origin = access.request_origin(request)
        except ValueError:
            origin = None
        if not origin:
            raise web.HTTPForbidden(text="Use the configured VisualNMS endpoint.")
        return await handler(request)

    broker = TerminalBroker(collector, access, opener)
    app = web.Application(client_max_size=2048, middlewares=[trusted_host])
    app.on_shutdown.append(broker.shutdown)

    telemetry_sessions = set()

    async def stop_telemetry(app):
        await asyncio.gather(*(ws.close(code=1001) for ws in list(telemetry_sessions)), return_exceptions=True)

    app.on_shutdown.append(stop_telemetry)

    async def index(request):
        return web.FileResponse(web_root / "index.html")

    async def state(request):
        return web.json_response(access.snapshot(collector), headers={"Cache-Control": "no-store"})

    async def socket(request):
        origin = request.headers.get("Origin")
        if origin is not None and origin.casefold() != access.request_origin(request):
            raise web.HTTPForbidden(text="WebSocket origin must match the workspace.")
        ws = web.WebSocketResponse(heartbeat=25, max_msg_size=2048)
        await ws.prepare(request)
        telemetry_sessions.add(ws)

        async def publish():
            rev = -1
            while not ws.closed:
                async with collector.changed:
                    await collector.changed.wait_for(lambda: collector.revision != rev)
                    snapshot = access.snapshot(collector)
                    rev = collector.revision
                # A slow viewer receives the latest state once its previous write finishes.
                await asyncio.wait_for(ws.send_json(snapshot), timeout=10)

        async def receive():
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    try:
                        event = json.loads(msg.data)
                    except (ValueError, RecursionError):
                        continue
                    if event == {"type": "rediscover"}:
                        collector.request_scan()

        tasks = [asyncio.create_task(f()) for f in (publish, receive)]
        try:
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                with suppress(ConnectionResetError, TimeoutError):
                    task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            telemetry_sessions.discard(ws)
            await ws.close()
        return ws

    async def lifecycle(app):
        task = asyncio.create_task(collector.run())
        def handle_failure(done):
            if not done.cancelled() and done.exception():
                logging.error("Collector stopped", exc_info=done.exception())
                # Let systemd restart the service instead of serving indefinitely stale data.
                os._exit(1)
        task.add_done_callback(handle_failure)
        yield
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        collector.snmp.close()

    app.cleanup_ctx.append(lifecycle)
    app.router.add_get("/", index)
    app.router.add_get("/ws", socket)
    app.router.add_get("/api/state", state)
    app.router.add_get("/visualnms-api/state", state)
    app.router.add_get("/visualnms-api/terminal/{device}/{protocol}", broker.handle)
    app.router.add_static("/terminal-assets/", web_root / "terminal-assets", show_index=False)
    app.router.add_static("/assets/", web_root / "assets", show_index=False)
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--community-file", default=os.environ.get("SNMP_COMMUNITY_FILE"))
    parser.add_argument("--port", type=int, default=18766)
    args = parser.parse_args()
    for binary in ("snmpget", "snmpbulkwalk"):
        if not shutil.which(binary):
            parser.error(f"Install the Net-SNMP client tools ({binary} missing).")
    inventory = json.loads(Path(args.config).read_text())
    devices, seed, interval = parse_inventory(inventory)
    access = AccessSettings.from_inventory(inventory)
    secret = (Path(args.community_file).read_text().strip() if args.community_file
              else os.environ.get("VISUALNMS_COMMUNITY", ""))
    app = create_app(Collector(devices, seed, interval, SNMP(secret)), access)
    web.run_app(app, host="127.0.0.1", port=args.port, access_log=None)
