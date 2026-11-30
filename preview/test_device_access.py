import asyncio
from dataclasses import replace
from copy import deepcopy
import unittest
from unittest.mock import Mock
from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from device_access import AccessSettings
from server import create_app


class InventoryTests(unittest.TestCase):
    def test_emulated_upgrade_and_production_isolation(self):
        inventory = {"devices":[{"name":"R1", "ip":"192.0.2.1", "consoleId":"demo_r1"}]}
        service = Mock()
        service.state.side_effect = lambda: deepcopy({"nodes":[{"id":"192.0.2.1", "consoleId":"demo_r1"}]})
        classic = AccessSettings.from_inventory(inventory).snapshot(service)
        self.assertEqual(classic["access"], {"mode":"emulated","default":"console"})
        self.assertEqual(classic["nodes"][0]["consoleId"], "demo_r1")
        self.assertEqual(classic["nodes"][0]["accessProtocols"], [])
        inventory["access"] = {"mode":"production","protocols":["telnet"]}
        prod = AccessSettings.from_inventory(inventory).snapshot(service)
        self.assertEqual(prod["access"], {"mode":"production","default":"inband"})
        self.assertNotIn("consoleId", prod["nodes"][0])
        self.assertEqual(prod["nodes"][0]["accessProtocols"], ["telnet"])

    def test_protocol_policy_and_separate_ports(self):
        inventory = {"access":{"mode":"production","protocols":["telnet"]},
                     "devices":[{"ip":"192.0.2.5","port":1161,"accessPorts":{"telnet":2323}},
                                {"ip":"192.0.2.6","accessProtocols":[]}]}
        result = AccessSettings.from_inventory(inventory)
        self.assertEqual(result.ports, {"192.0.2.5":{"telnet":2323},"192.0.2.6":{}})
        inventory["devices"][0]["accessProtocols"] = ["ssh"]
        with self.assertRaises(ValueError):
            AccessSettings.from_inventory(inventory)


class CollectorFixture:
    def __init__(self):
        self.snmp = Mock()
        self.nodes = {"192.0.2.5": True}

    async def run(self):
        await asyncio.Event().wait()

    def state(self):
        return {"nodes": [{"id":"192.0.2.5", "consoleId":"old"}]}


class TerminalFixture:
    def __init__(self):
        self.reads = asyncio.Queue()
        self.input = []
        self.sizes = []
        self.closed = asyncio.Event()

    async def read(self):
        return await self.reads.get()

    async def write(self, data):
        self.input.append(data)
        await self.reads.put(data)

    async def resize(self, cols, rows):
        self.sizes.append((cols, rows))

    async def close(self):
        self.closed.set()


class TerminalRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls = []
        self.device = TerminalFixture()
        async def open_terminal(**kwargs):
            self.calls.append(kwargs)
            return self.device
        self.settings = AccessSettings.from_inventory({
            "access":{"mode":"production","protocols":["telnet"],"maxSessions":1},
            "devices":[{"ip":"192.0.2.5","port":161},{"ip":"192.0.2.6"}]})
        self.client = TestClient(TestServer(create_app(CollectorFixture(), self.settings, open_terminal)))
        await self.client.start_server()
        self.path = "/visualnms-api/terminal/192.0.2.5/telnet"
        self.origin = str(self.client.make_url("/").origin())

    async def asyncTearDown(self):
        await self.client.close()

    async def test_session_io_limit_and_close(self):
        ws = await self.client.ws_connect(self.path, origin=self.origin)
        await ws.send_json({"type":"open", "cols":80, "rows":24})
        self.assertEqual((await ws.receive_json())["type"], "ready")
        self.assertEqual(self.calls[0]["host"], "192.0.2.5")
        self.assertEqual(self.calls[0]["port"], 23)
        with self.assertRaises(WSServerHandshakeError) as cm:
            await self.client.ws_connect(self.path, origin=self.origin)
        self.assertEqual(cm.exception.status, 503)
        await ws.send_json({"type":"resize","cols":122,"rows":38})
        await ws.send_bytes(b"device input")
        self.assertEqual(await ws.receive_bytes(), b"device input")
        self.assertEqual(self.device.sizes, [(80,24), (122,38)])
        await ws.close()
        await asyncio.wait_for(self.device.closed.wait(), 2)

    async def test_requires_origin_inventory_discovery_and_enabled_protocol(self):
        for path, origin, expected in [(self.path, None, 403), (self.path, "https://other.example", 403),
                (self.path.replace(".5/", ".6/"), self.origin, 404),
                (self.path.replace("telnet", "ssh"), self.origin, 404)]:
            with self.subTest(path=path, origin=origin):
                with self.assertRaises(WSServerHandshakeError) as cm:
                    await self.client.ws_connect(path, origin=origin)
                self.assertEqual(cm.exception.status, expected)
        self.assertFalse(self.calls)

    async def test_rejects_browser_destination_and_unbounded_geometry(self):
        for extra in [{"host":"192.0.2.8"}, {"cols":100000}, {"rows":False}]:
            ws = await self.client.ws_connect(self.path, origin=self.origin)
            await ws.send_json({"type":"open","cols":80,"rows":24, **extra})
            self.assertEqual((await ws.receive_json())["type"], "error")
            await ws.close()
        self.assertFalse(self.calls)

    async def test_remote_proxy_and_production_routes(self):
        settings = replace(self.settings, public_origin="https://monitor.example")
        async with TestClient(TestServer(create_app(CollectorFixture(), settings))) as proxy:
            response = await proxy.get("/visualnms-api/state", headers={"Host":"monitor.example"})
            self.assertEqual(response.status, 403)
            self.assertEqual((await proxy.get("/visualnms-api/state")).status, 403)
            response = await proxy.get("/visualnms-api/state", headers={
                "Host":"monitor.example:443","X-VisualNMS-User":"operator"})
            self.assertEqual(response.status, 200)
            result = await response.json()
            self.assertNotIn("consoleId", result["nodes"][0])
        self.assertEqual((await self.client.get("/weblab/")).status, 404)
        self.assertEqual((await self.client.get("/terminal-assets/xterm.js")).status, 200)
