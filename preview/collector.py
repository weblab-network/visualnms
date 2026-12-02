"""Read-only SNMP discovery and interface traffic for the local VisualNMS preview."""

import asyncio
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
import ipaddress
import json
import os
from pathlib import Path
import re
import tempfile
import time

SYSTEM = ".1.3.6.1.2.1.1"
SYSNAME, SYSDESC, UPTIME = (SYSTEM + suffix for suffix in (".5.0", ".1.0", ".3.0"))
IF = ".1.3.6.1.2.1.2.2.1"
IFX = ".1.3.6.1.2.1.31.1.1.1"
IFNAME, IFDESC, SPEED, HIGH_SPEED = IFX + ".1", IF + ".2", IF + ".5", IFX + ".15"
HCIN, HCOUT, IN, OUT, DISCONT = IFX + ".6", IFX + ".10", IF + ".10", IF + ".16", IFX + ".19"
CDP = ".1.3.6.1.4.1.9.9.23.1.2.1.1"
CDP_IP, CDP_NAME, CDP_PORT = CDP + ".4", CDP + ".6", CDP + ".7"
LLDP = ".1.0.8802.1.1.2.1"
LL_LOCAL = LLDP + ".3.7.1"
LL_ID, LL_DESC = LL_LOCAL + ".3", LL_LOCAL + ".4"
LL_REMOTE = LLDP + ".4.1.1"
LL_PORT, LL_PORT_DESC, LL_NAME = LL_REMOTE + ".7", LL_REMOTE + ".8", LL_REMOTE + ".9"
LL_ADDR = LLDP + ".4.2.1.4"
ALIAS, ADMIN = IFX + ".18", IF + ".7"
IP_IFINDEX = ".1.3.6.1.2.1.4.20.1.2"
VRF_IFINDEX, VRF_PROTO = (".1.3.6.1.3.118.1.4.1.1." + column for column in ("8", "10"))


def normalized_port(value):
    value = value.strip().lower().replace(" ", "")
    return re.sub(r"^(ethernet|eth|et|gigabitethernet|gi|fastethernet|fa|tengigabitethernet|te|serial|se)(?=\d)",
                  lambda m: {"ethernet": "et", "eth": "et", "gigabitethernet": "gi",
                             "fastethernet": "fa", "tengigabitethernet": "te", "serial": "se"}.get(m[1], m[1]), value)


def as_text(value):
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace").strip("\x00 ")
    return str(value) if value is not None else ""


def parse_output(output):
    """Parse numeric OIDs and typed values (Net-SNMP -Onetx, empty MIB set)."""
    fields = {}
    previous = None
    for line in output.splitlines():
        if line.startswith(".") and " = " in line:
            previous, value = line.split(" = ", 1)
            # At the end of a VACM view Net-SNMP repeats the last real OID with
            # an exception. Keep the value returned immediately before it.
            if value.startswith("No more variables left in this MIB View"):
                previous = None
                continue
            fields[previous] = value.strip()
        elif (previous and fields[previous].startswith("Hex-STRING:")
              and re.fullmatch(r"(?:[0-9A-Fa-f]{2}\s*)+", line.strip())):
            fields[previous] += " " + line.strip()
    values = {}
    for oid, raw in fields.items():
        kind, sep, value = raw.partition(":")
        if not sep:
            if raw.isdecimal():
                values[oid] = int(raw)
            continue
        value = value.strip()
        if kind in ("Gauge32", "Counter32", "Counter64", "INTEGER", "Unsigned32", "Timeticks"):
            match = re.match(r"\(?(-?\d+)", value)
            if match:
                values[oid] = int(match[1])
        elif kind == "Hex-STRING":
            try:
                values[oid] = bytes.fromhex(value)
            except ValueError:
                continue
        elif kind in ("STRING", "IpAddress"):
            values[oid] = value.strip('"')
    return values


@dataclass(frozen=True)
class Device:
    ip: str
    name: str
    kind: str
    console_id: str | None
    target: str
    port: int


def parse_inventory(data):
    devices = {}
    for obj in data["devices"]:
        ip = str(ipaddress.IPv4Address(obj["ip"]))
        target = str(ipaddress.IPv4Address(obj.get("target", ip)))
        kind = obj.get("kind", "device")
        port = int(obj.get("port", 161))
        if ip in devices or not 0 < port < 65536 or kind not in ("router", "switch", "device"):
            raise ValueError("Invalid or duplicate SNMP inventory entry")
        devices[ip] = Device(ip, obj["name"], kind, obj.get("consoleId"), target, port)
    seed = str(ipaddress.IPv4Address(data["seed"]))
    names = [d.name.split(".")[0].casefold() for d in devices.values()]
    if seed not in devices or len(names) != len(set(names)) or "" in names:
        raise ValueError("A listed seed and distinct device hostnames are required")
    interval = float(data.get("interval", 2))
    if not 1 <= interval <= 300:
        raise ValueError("Polling interval must be between 1 and 300 seconds")
    return devices, seed, interval


def read_config(path):
    return parse_inventory(json.loads(Path(path).read_text()))


class SNMP:
    def __init__(self, community):
        if not community or not re.fullmatch(r"[!-~]+", community) or any(c in community for c in '#"\\'):
            raise ValueError("Provide a nonempty single-token lab SNMP read community")
        self.directory = tempfile.TemporaryDirectory(prefix="visualnms-snmp-")
        conf = Path(self.directory.name) / "snmp.conf"
        conf.touch(mode=0o600)
        conf.write_text(f"defCommunity {community}\n")
        self.env = {**os.environ, "SNMPCONFPATH": self.directory.name, "SNMP_PERSISTENT_DIR": self.directory.name,
                    "LC_ALL": "C", "MIBS": ""}
        self.env.pop("VISUALNMS_COMMUNITY", None)
        self.limit = asyncio.Semaphore(14)

    def close(self):
        self.directory.cleanup()

    async def query(self, device, oids, *, walk=False):
        cmd = ["snmpbulkwalk", "-Cr16"] if walk else ["snmpget"]
        cmd += ["-v2c", "-Onetx", "-Ih", "-t", "1", "-r", "0", f"udp:{device.target}:{device.port}", *oids]
        async with self.limit:
            proc = await asyncio.create_subprocess_exec(*cmd, env=self.env, stdout=asyncio.subprocess.PIPE,
                                                        stderr=asyncio.subprocess.DEVNULL)
            try:
                output, _ = await asyncio.wait_for(proc.communicate(), timeout=6)
            except (TimeoutError, asyncio.CancelledError):
                if proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                await proc.wait()
                raise
        if proc.returncode:
            return {}
        return parse_output(output.decode("ascii", errors="replace"))

    async def table(self, device, oid):
        try:
            values = await self.query(device, [oid], walk=True)
        except TimeoutError:
            return {}
        return {k[len(oid) + 1:]: v for k, v in values.items() if k.startswith(oid + ".")}


@dataclass
class Node:
    device: Device
    name: str
    description: str
    ports: dict
    port_numbers: dict
    speeds: dict
    vrfs: list = field(default_factory=list)
    customers: list = field(default_factory=list)
    # The classic map can display admin-up port hints with no CDP/LLDP report.
    # Keep this evidence separate from discovered neighbors and customer aliases.
    unpeered_ports: set = field(default_factory=set)

    def to_json(self):
        d = self.device
        return {"id": d.ip, "ip": d.ip, "name": self.name, "kind": d.kind, "description": self.description,
                "consoleId": d.console_id, "vrfs": self.vrfs, "customerInterfaces": self.customers}


@dataclass(frozen=True)
class Neighbor:
    peer: str
    ifindex: str
    local_port: str
    remote_port: str
    protocol: str


def read_services(node, tables, neighbor_indices):
    by_vrf = {}
    for key, index in tables[VRF_IFINDEX].items():
        # Only locally originated routes are evidence for this device's interface membership.
        if tables[VRF_PROTO].get(key) != 2 or str(index) not in node.ports:
            continue
        parts = key.split(".")
        try:
            size = int(parts[0])
            if not 0 < size < len(parts):
                continue
            name = bytes(int(b) for b in parts[1:1 + size]).decode()
        except (ValueError, UnicodeError):
            continue
        by_vrf.setdefault(name, set()).add(str(index))
    node.vrfs = [{"name": name, "ports": sorted(node.ports[i] for i in indices)}
                 for name, indices in sorted(by_vrf.items())]
    # A described routed attachment is useful evidence, even if its peer has no SNMP identity.
    # Never turn an ifAlias into a discovered device, or treat an unnumbered empty switch port as a customer.
    routed = {str(i) for i in tables[IP_IFINDEX].values()}
    management = str(tables[IP_IFINDEX].get(node.device.ip, ""))
    for i, value in tables[ALIAS].items():
        label = as_text(value)
        if (i in node.ports and label and i in routed and i != management and i not in neighbor_indices
                and tables[ADMIN].get(i) == 1):
            node.customers.append({"name": label, "port": node.ports[i],
                                   "vrfs": sorted(v for v, members in by_vrf.items() if i in members)})


async def inspect_device(snmp, device, devices_by_name, allowed_ips):
    """Return proven neighbors only. Peer addresses and names never become unrestricted poll targets."""
    try:
        ident = await snmp.query(device, [SYSNAME, SYSDESC])
    except TimeoutError:
        ident = {}
    if not as_text(ident.get(SYSNAME)):
        return None, []
    oids = (IFNAME, IFDESC, SPEED, HIGH_SPEED, CDP_NAME, CDP_PORT, CDP_IP,
            LL_ID, LL_DESC, LL_NAME, LL_PORT, LL_PORT_DESC, LL_ADDR, ALIAS, ADMIN, IP_IFINDEX, VRF_IFINDEX, VRF_PROTO)
    tables = dict(zip(oids, await asyncio.gather(*(snmp.table(device, o) for o in oids))))
    ports = {i: as_text(n) for i, n in {**tables[IFDESC], **tables[IFNAME]}.items()}
    numbers = {normalized_port(as_text(p)): i for o in (IFDESC, IFNAME) for i, p in tables[o].items()}
    speeds = dict(tables[SPEED])
    for i, mbps in tables[HIGH_SPEED].items():
        if isinstance(mbps, int) and mbps > 0:
            speeds[i] = mbps * 1_000_000
    node = Node(device, as_text(ident[SYSNAME]), as_text(ident.get(SYSDESC)), ports, numbers, speeds)
    neighbor_indices = set()
    found = []
    def peer_id(name, addr):
        if addr in allowed_ips:
            return addr
        return devices_by_name.get(as_text(name).split(".")[0].casefold())

    for key, name in tables[CDP_NAME].items():
        index = key.partition(".")[0]
        neighbor_indices.add(index)
        addr = tables[CDP_IP].get(key)
        if isinstance(addr, bytes) and len(addr) == 4:
            addr = str(ipaddress.IPv4Address(addr))
        peer = peer_id(name, addr)
        remote = as_text(tables[CDP_PORT].get(key))
        if peer and peer != device.ip and index in ports and remote:
            found.append(Neighbor(peer, index, ports[index], remote, "CDP"))
    lldp_addresses = {}
    for suffix in tables[LL_ADDR]:
        parts = suffix.split(".")
        if len(parts) == 9 and parts[3:5] == ["1", "4"]:
            lldp_addresses[".".join(parts[:3])] = ".".join(parts[5:])
    for key, name in tables[LL_NAME].items():
        parts = key.split(".")
        if len(parts) != 3:
            continue
        bridge_port = parts[1]
        local_names = (tables[LL_ID].get(bridge_port), tables[LL_DESC].get(bridge_port))
        index = next((numbers[normalized_port(as_text(n))] for n in local_names if normalized_port(as_text(n)) in numbers), None)
        if index:
            neighbor_indices.add(index)
        peer = peer_id(name, lldp_addresses.get(key))
        # LLDP local port numbers are not generally IF-MIB ifIndex values.
        if peer and peer != device.ip and index and key in tables[LL_PORT]:
            remote = as_text(tables[LL_PORT].get(key))
            if not remote or not remote.isprintable() or ":" in remote:
                remote = as_text(tables[LL_PORT_DESC].get(key))
            if remote:
                found.append(Neighbor(peer, index, ports[index], remote, "LLDP"))
    read_services(node, tables, neighbor_indices)
    node.unpeered_ports = {ports[i] for i, admin in tables[ADMIN].items()
                           if admin == 1 and i in ports and i not in neighbor_indices}
    return node, found


@dataclass
class Link:
    id: str
    a: str
    b: str
    aPort: str
    bPort: str
    protocol: str
    protocols: set = field(default_factory=set)
    samples: deque = field(default_factory=lambda: deque(maxlen=60))

    def to_json(self):
        return {"id": self.id, "a": self.a, "b": self.b, "aPort": self.aPort, "bPort": self.bPort,
                "protocol": self.protocol, "protocols": sorted(self.protocols), "samples": list(self.samples)}


@dataclass(frozen=True)
class Reading:
    when: float
    uptime: int
    discontinuity: int | None
    width: int
    inbound: int
    outbound: int


def rates(previous, current, speed):
    if not previous or current.width != previous.width or current.uptime < previous.uptime:
        return None, None
    dt = current.when - previous.when
    if dt <= 0 or current.discontinuity != previous.discontinuity:
        return None, None
    maximum = 1 << current.width
    # At this line speed and interval a full cycle is possible. Prefer HC counters.
    if speed and dt * speed / 8 >= maximum:
        return None, None

    def delta(old, new):
        if not (0 <= old < maximum and 0 <= new < maximum):
            return None
        diff = new - old
        if diff < 0:
            diff += maximum
            if speed:
                if diff > dt * speed / 8 * 1.05:
                    return None
            elif old < maximum * .9 or new > maximum * .1:
                return None
        return round(diff * 8 / dt, 2)
    return delta(previous.inbound, current.inbound), delta(previous.outbound, current.outbound)


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Collector:
    def __init__(self, devices, seed, interval, snmp):
        self.devices, self.seed, self.interval, self.snmp = devices, seed, interval, snmp
        self.by_name = {d.name.split(".")[0].casefold(): d.ip for d in devices.values()}
        self.nodes, self.links, self.previous = {}, {}, {}
        self.scan_warnings, self.poll_warnings = [], []
        self.phase, self.updated = "waiting", now_iso()
        self.revision = 0
        self.changed = asyncio.Condition()
        self.rescan = asyncio.Event()
        self.last_scan = -float("inf")

    def state(self):
        return {"type": "snapshot", "phase": self.phase, "updatedAt": self.updated, "revision": self.revision,
                "seed": self.seed, "interval": self.interval, "nodes": [n.to_json() for n in self.nodes.values()],
                "links": [l.to_json() for l in self.links.values()], "warnings": self.scan_warnings + self.poll_warnings}

    async def publish(self):
        async with self.changed:
            self.updated = now_iso()
            self.revision += 1
            self.changed.notify_all()

    def request_scan(self):
        if self.phase != "discovering" and time.monotonic() - self.last_scan >= 15:
            self.rescan.set()

    async def discover(self):
        self.last_scan = time.monotonic()
        self.phase = "discovering"
        self.scan_warnings, self.poll_warnings = [], []
        history = self.links
        self.nodes, self.links, self.previous = {}, {}, {}
        queue, seen, reports = deque([self.seed]), {self.seed}, []
        await self.publish()
        while queue:
            ip = queue.popleft()
            node, neighbors = await inspect_device(self.snmp, self.devices[ip], self.by_name, self.devices)
            if not node:
                self.scan_warnings.append(f"{self.devices[ip].name} did not answer SNMP at {ip}.")
            else:
                self.nodes[ip] = node
                for n in neighbors:
                    reports.append((ip, n))
                    if n.peer not in seen:
                        seen.add(n.peer)
                        queue.append(n.peer)
                for owner, n in reports:
                    if owner not in self.nodes or n.peer not in self.nodes:
                        continue
                    endpoints = sorted(((owner, n.local_port), (n.peer, n.remote_port)))
                    (a, ap), (b, bp) = endpoints
                    key = f"{a}/{normalized_port(ap)}--{b}/{normalized_port(bp)}"
                    if key not in self.links:
                        self.links[key] = Link(key, a, b, ap, bp, n.protocol)
                        if key in history:
                            self.links[key].samples = history[key].samples
                    self.links[key].protocols.add(n.protocol)
            await self.publish()
        self.phase = "monitoring" if self.nodes else "waiting"
        await self.publish()

    async def sample_node(self, node, indices):
        result = {}
        ordered = sorted(indices)
        # Small GET batches keep replies below the usual UDP MTU on lab links.
        for start in range(0, len(ordered), 4):
            chunk = ordered[start:start + 4]
            keys = [UPTIME] + [f"{o}.{i}" for i in chunk for o in (HCIN, HCOUT, IN, OUT, DISCONT)]
            try:
                values = await self.snmp.query(node.device, keys)
            except TimeoutError:
                continue
            uptime = values.get(UPTIME)
            if not isinstance(uptime, int):
                continue
            stamp = time.monotonic()
            for i in chunk:
                for width, ino, outo in ((64, HCIN, HCOUT), (32, IN, OUT)):
                    a, b = values.get(f"{ino}.{i}"), values.get(f"{outo}.{i}")
                    if isinstance(a, int) and isinstance(b, int):
                        result[i] = Reading(stamp, uptime, values.get(f"{DISCONT}.{i}"), width, a, b)
                        break
        return result

    async def poll(self):
        # Sample one side only; choose the far end if only its ifIndex was resolved.
        per_node, sources = {}, {}
        for l in self.links.values():
            for ip, port, reverse in ((l.a, l.aPort, False), (l.b, l.bPort, True)):
                index = self.nodes[ip].port_numbers.get(normalized_port(port))
                if index:
                    sources[l.id] = ip, index, reverse
                    per_node.setdefault(ip, set()).add(index)
                    break
        by_ip = dict(zip(per_node, await asyncio.gather(*(self.sample_node(self.nodes[ip], ii) for ip, ii in per_node.items()))))
        self.poll_warnings = [f"Missing interface counters on {self.nodes[ip].name}." for ip in per_node if len(by_ip[ip]) < len(per_node[ip])]
        latest = {(ip, i): reading for ip, table in by_ip.items() for i, reading in table.items()}
        stamp = time.time()
        for l in self.links.values():
            inbound = outbound = None
            if l.id in sources:
                ip, i, reverse = sources[l.id]
                r = latest.get((ip, i))
                if r:
                    inbound, outbound = rates(self.previous.get((ip, i)), r, self.nodes[ip].speeds.get(i))
                    if reverse:
                        inbound, outbound = outbound, inbound
            l.samples.append({"t": stamp, "inBps": inbound, "outBps": outbound})
        self.previous = latest
        await self.publish()

    async def run(self):
        while True:
            self.rescan.clear()
            await self.discover()
            interval = 300 if len(self.nodes) == len(self.devices) else 30
            deadline = time.monotonic() + interval
            while time.monotonic() < deadline and not self.rescan.is_set():
                start = time.monotonic()
                await self.poll()
                delay = max(.1, min(self.interval, deadline - start) - (time.monotonic() - start))
                try:
                    await asyncio.wait_for(self.rescan.wait(), delay)
                except TimeoutError:
                    pass
