"""Operator-configured access to management addresses in the discovery inventory."""
from dataclasses import dataclass
from ipaddress import IPv4Address
import os
from pathlib import Path
from urllib.parse import urlsplit


def _port(value):
    if type(value) is not int or not 1 <= value <= 65535:
        raise ValueError("Expected a TCP port from 1 to 65535")
    return value


def _protocols(value):
    if not isinstance(value, list) or any(p not in ("ssh", "telnet") for p in value):
        raise ValueError("Access protocols must be a list of ssh and/or telnet")
    return tuple(dict.fromkeys(value))


def _file(value):
    if not isinstance(value, str) or not value:
        raise ValueError("Configure a readable file for SSH trust or jump identity")
    if value.startswith("credential:"):
        name = value.removeprefix("credential:")
        directory = os.environ.get("CREDENTIALS_DIRECTORY")
        if not directory or not name or Path(name).name != name or name in (".", ".."):
            raise ValueError("Expected a systemd credential name and credential directory")
        value = str(Path(directory) / name)
    if not Path(value).is_absolute() or not Path(value).is_file() or not os.access(value, os.R_OK):
        raise ValueError("SSH trust and identity files must be readable absolute paths")
    return value


def _authority(authority, scheme):
    if not authority or any(ch in "@/?#\\" or ch.isspace() for ch in authority) or authority.endswith(":"):
        raise ValueError("Invalid host authority")
    parsed = urlsplit("//" + authority)
    if not parsed.hostname:
        raise ValueError("Missing hostname")
    host = parsed.hostname
    if ":" in host:
        host = "[" + host + "]"
    port = parsed.port
    if port is None or port == (443 if scheme == "https" else 80):
        return host
    return f"{host}:{_port(port)}"


@dataclass(frozen=True)
class AccessSettings:
    mode: str
    default: str
    ports: dict
    known_hosts: str | None
    jump: dict | None
    public_origin: str | None
    max_sessions: int

    @classmethod
    def from_inventory(cls, inventory):
        config = inventory.get("access", {})
        devices = inventory["devices"]
        mode = config.get("mode", "emulated" if any(d.get("consoleId") for d in devices) else "production")
        default = config.get("default", "console" if mode == "emulated" else "inband")
        if mode not in ("production", "emulated") or default not in ("inband", "console"):
            raise ValueError("Invalid device access mode or default")
        if mode == "production" and default != "inband":
            raise ValueError("Production uses in-band device access")
        protocols = _protocols(config.get("protocols", ["ssh"] if mode == "production" and "access" in inventory else []))
        ports = {}
        for device in devices:
            allowed = _protocols(device["accessProtocols"]) if "accessProtocols" in device else protocols
            if not set(allowed).issubset(protocols):
                raise ValueError("Device accessProtocols must be enabled in access.protocols")
            overrides = device.get("accessPorts", {})
            if not isinstance(overrides, dict) or any(p not in ("ssh", "telnet") for p in overrides):
                raise ValueError("Invalid accessPorts")
            ports[str(IPv4Address(device["ip"]))] = {
                p: _port(overrides.get(p, 22 if p == "ssh" else 23)) for p in allowed
            }
        known = _file(config.get("knownHosts")) if any("ssh" in p for p in ports.values()) else None
        jump = config.get("jump")
        if jump is not None:
            if not isinstance(jump, dict) or not all(isinstance(jump.get(k), str) and jump[k].strip()
                                                      for k in ("host", "username")):
                raise ValueError("Configure a jump host and SSH username")
            jump = {"host": jump["host"], "username": jump["username"], "port": _port(jump.get("port", 22)),
                    "identity_file": _file(jump.get("identityFile")), "known_hosts": _file(jump.get("knownHosts"))}
        origin = config.get("publicOrigin")
        if origin is not None:
            parsed = urlsplit(origin)
            if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or
                    parsed.password is not None or parsed.path or parsed.query or parsed.fragment):
                raise ValueError("publicOrigin must be an HTTPS origin without a path")
            origin = "https://" + _authority(parsed.netloc, "https")
        limit = config.get("maxSessions", 32)
        if type(limit) is not int or limit < 1:
            raise ValueError("maxSessions must be a positive integer")
        return cls(mode, default, ports, known, jump, origin, limit)

    def snapshot(self, collector):
        result = collector.state()
        result["access"] = {"mode": self.mode, "default": self.default}
        for node in result["nodes"]:
            node["accessProtocols"] = list(self.ports[node["id"]])
            if self.mode == "production":
                node.pop("consoleId", None)
        return result

    def request_origin(self, request):
        # Local servers accept the hostnames used with SSH loopback forwarding. A remote
        # installation must opt in to an exact HTTPS origin and authenticate at its proxy.
        if self.public_origin:
            expected = "https://" + _authority(request.host, "https")
            if expected == self.public_origin and request.headers.get("X-VisualNMS-User", "").strip():
                return self.public_origin
            return None
        authority = _authority(request.host, request.scheme)
        if urlsplit("//" + authority).hostname in ("localhost", "127.0.0.1", "::1"):
            return request.scheme + "://" + authority
        return None
