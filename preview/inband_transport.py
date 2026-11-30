"""Interactive device streams. The caller resolves the device and jump from trusted inventory."""

import asyncio
from contextlib import AsyncExitStack, suppress
from pathlib import Path
import struct

READ_SIZE = 16384
OPEN_TIMEOUT = 20
IAC, DONT, DO, WONT, WILL, SB, SE = 255, 254, 253, 252, 251, 250, 240
BINARY, ECHO, SGA, TTYPE, NAWS = 0, 1, 3, 24, 31


class JumpConnectionError(Exception):
    """The configured jump host could not be opened."""


def public_error(exc):
    """Return an operator-facing message without exposing host paths, credentials or server banners."""
    jump = isinstance(exc, JumpConnectionError)
    if jump:
        exc = exc.__cause__
    peer = "jump host" if jump else "device"
    if isinstance(exc, ImportError):
        return "SSH support is unavailable on the VisualNMS host."
    try:
        import asyncssh
    except ImportError:
        asyncssh = None
    if asyncssh:
        if isinstance(exc, asyncssh.HostKeyNotVerifiable):
            return f"SSH host key for the {peer} could not be verified."
        if isinstance(exc, asyncssh.PermissionDenied):
            return f"SSH authentication to the {peer} was denied."
        if isinstance(exc, asyncssh.KeyExchangeFailed):
            return f"SSH negotiation with the {peer} failed."
        if isinstance(exc, asyncssh.ChannelOpenError):
            return "The remote endpoint refused the requested terminal or forwarded connection."
        if isinstance(exc, asyncssh.DisconnectError):
            return f"The {peer} closed the SSH connection."
        if isinstance(exc, asyncssh.KeyImportError):
            return "The configured SSH key material could not be loaded."
    if isinstance(exc, (FileNotFoundError, PermissionError)):
        return "The VisualNMS service could not read the configured SSH trust or identity file."
    if isinstance(exc, TimeoutError):
        return f"Timed out connecting to the {peer}."
    if isinstance(exc, ConnectionRefusedError):
        return f"The {peer} refused the connection."
    if isinstance(exc, (ConnectionResetError, BrokenPipeError)):
        return f"The {peer} disconnected."
    if isinstance(exc, OSError):
        return f"The {peer} is unreachable over its configured management route."
    return f"Unable to open or continue the terminal session with the {peer}."


def _dimensions(cols, rows):
    if not all(type(v) is int and 1 <= v <= 65535 for v in (cols, rows)):
        raise ValueError("Invalid terminal dimensions")
    return cols, rows


async def _close(resource):
    resource.close()
    with suppress(OSError):
        try:
            await asyncio.wait_for(resource.wait_closed(), 3)
        except TimeoutError:
            if hasattr(resource, "abort"):
                resource.abort()
            elif hasattr(resource, "channel"):
                resource.channel.abort()
            else:
                resource.transport.abort()


class SSHDeviceTerminal:
    def __init__(self, process, resources):
        self.process = process
        self.resources = resources

    async def read(self):
        return await self.process.stdout.read(READ_SIZE)

    async def write(self, data):
        self.process.stdin.write(data)
        await self.process.stdin.drain()

    async def resize(self, cols, rows):
        self.process.change_terminal_size(*_dimensions(cols, rows))

    async def close(self):
        await self.resources.aclose()


class TelnetDeviceTerminal:
    """Negotiate only data/terminal options. Never interpret user input as local commands."""

    def __init__(self, reader, writer, cols, rows, resources):
        self.reader, self.writer = reader, writer
        self.cols, self.rows = cols, rows
        self.resources = resources
        self.local_options = set()
        self.remote_options = set()
        self.state = "data"
        self.verb = None
        self.suboption = bytearray()
        self.after_cr = False

    def _window_size(self):
        size = struct.pack("!HH", self.cols, self.rows).replace(b"\xff", b"\xff\xff")
        return bytes((IAC, SB, NAWS)) + size + bytes((IAC, SE))

    def _negotiate(self, verb, option):
        # React to peer offers. Duplicate requests for an active option need no reply.
        if verb in (DO, DONT):
            active = self.local_options
            accept, refuse = WILL, WONT
            supported = (BINARY, SGA, NAWS, TTYPE)
        else:
            active = self.remote_options
            accept, refuse = DO, DONT
            supported = (BINARY, SGA, ECHO)

        if verb in (DONT, WONT):
            if option not in active:
                return b""
            active.remove(option)
            return bytes((IAC, refuse, option))
        if option not in supported:
            return bytes((IAC, refuse, option))
        if option in active:
            return b""
        active.add(option)
        reply = bytes((IAC, accept, option))
        if verb == DO and option == NAWS:
            reply += self._window_size()
        return reply

    def _decode(self, chunk):
        output, replies = bytearray(), bytearray()
        for value in chunk:
            if self.state == "data":
                if value == IAC:
                    self.state = "iac"
                    continue
                if value != 0 or not self.after_cr:
                    output.append(value)
                self.after_cr = value == 13 and BINARY not in self.remote_options
            elif self.state == "iac":
                self.state = "data"
                if value == IAC:
                    output.append(IAC)
                    self.after_cr = False
                elif value in (WILL, WONT, DO, DONT):
                    self.verb, self.state = value, "option"
                elif value == SB:
                    self.suboption.clear()
                    self.state = "sb"
            elif self.state == "option":
                replies.extend(self._negotiate(self.verb, value))
                self.state = "data"
            elif self.state == "sb":
                if value == IAC:
                    self.state = "sb-iac"
                elif len(self.suboption) < 3:
                    # Only TTYPE SEND (two bytes) is meaningful; bound malformed input.
                    self.suboption.append(value)
            elif self.state == "sb-iac":
                if value == SE:
                    if TTYPE in self.local_options and self.suboption == bytes((TTYPE, 1)):
                        replies.extend(bytes((IAC, SB, TTYPE, 0)) + b"xterm" + bytes((IAC, SE)))
                    self.state = "data"
                else:
                    if len(self.suboption) < 3:
                        self.suboption.append(IAC)
                    self.state = "sb"
        return bytes(output), bytes(replies)

    async def read(self):
        while chunk := await self.reader.read(READ_SIZE):
            output, replies = self._decode(chunk)
            if replies:
                self.writer.write(replies)
                await self.writer.drain()
            if output:
                return output
            await asyncio.sleep(0)
        return b""

    async def write(self, data):
        if BINARY not in self.local_options:
            # A terminal's Enter key produces CR; an NVT newline is CR LF.
            data = data.replace(b"\r\n", b"\n").replace(b"\r", b"\n").replace(b"\n", b"\r\n")
        self.writer.write(data.replace(b"\xff", b"\xff\xff"))
        await self.writer.drain()

    async def resize(self, cols, rows):
        self.cols, self.rows = _dimensions(cols, rows)
        if NAWS in self.local_options:
            self.writer.write(self._window_size())
            await self.writer.drain()

    async def close(self):
        await self.resources.aclose()


async def _connect_ssh(host, port, username, known_hosts, *, password=None, identity=None, tunnel=None):
    import asyncssh

    if not isinstance(known_hosts, (str, Path)) or not str(known_hosts):
        raise ValueError("SSH requires a trusted known_hosts file")
    if not isinstance(username, str) or not username:
        raise ValueError("SSH requires a username")
    if identity is not None and (not isinstance(identity, (str, Path)) or not str(identity)):
        raise ValueError("A jump host requires an explicit identity file")

    return await asyncssh.connect(
        host, port, username=username, password=password, tunnel=tunnel, config=None,
        known_hosts=str(known_hosts), x509_trusted_certs=None, x509_trusted_cert_paths=[],
        client_keys=[str(identity)] if identity is not None else None,
        public_key_auth=identity is not None, kbdint_auth=identity is None, password_auth=identity is None,
        agent_path=None, agent_forwarding=False, host_based_auth=False, gss_auth=False, gss_kex=False,
        keepalive_interval=30, keepalive_count_max=3,
    )


async def open_terminal(*, host, port, protocol, username=None, password=None,
                        cols=80, rows=24, known_hosts=None, jump=None):
    """Open an interactive device CLI. No command, subsystem, or forwarding endpoint comes from the client."""
    cols, rows = _dimensions(cols, rows)
    if protocol not in ("ssh", "telnet"):
        raise ValueError("Unsupported terminal protocol")
    async with AsyncExitStack() as resources:
        async with asyncio.timeout(OPEN_TIMEOUT):
            tunnel = None
            if jump is not None:
                if not jump.get("identity_file"):
                    raise ValueError("A jump host requires an explicit identity file")
                try:
                    tunnel = await _connect_ssh(jump["host"], jump["port"], jump["username"],
                                                jump["known_hosts"], identity=jump["identity_file"])
                except Exception as exc:
                    raise JumpConnectionError() from exc
                resources.push_async_callback(_close, tunnel)
            if protocol == "telnet":
                if tunnel is None:
                    reader, writer = await asyncio.open_connection(host, port)
                else:
                    reader, writer = await tunnel.open_connection(host, port, encoding=None)
                resources.push_async_callback(_close, writer)
                return TelnetDeviceTerminal(reader, writer, cols, rows, resources.pop_all())

            import asyncssh
            connection = await _connect_ssh(host, port, username, known_hosts, password=password, tunnel=tunnel)
            resources.push_async_callback(_close, connection)
            process = await connection.create_process(term_type="xterm", term_size=(cols, rows),
                                                      encoding=None, stderr=asyncssh.STDOUT)
            return SSHDeviceTerminal(process, resources.pop_all())
