"""Exercise device access on disposable local TCP/SSH listeners, without operating a lab."""
import asyncio
from pathlib import Path
import tempfile
import unittest

import asyncssh

from inband_transport import (BINARY, DO, IAC, NAWS, SB, SE, SGA, TTYPE, WILL, WONT,
                              JumpConnectionError, open_terminal, public_error)


async def read_until(terminal, marker):
    output = bytearray()
    async with asyncio.timeout(3):
        while marker not in output:
            data = await terminal.read()
            if not data:
                raise AssertionError("Premature terminal EOF")
            output.extend(data)
    return bytes(output)


class DeviceCLI(asyncssh.SSHServerSession):
    def __init__(self, sizes):
        self.sizes = sizes

    def connection_made(self, chan):
        self.chan = chan

    def pty_requested(self, term_type, term_size, term_modes):
        if term_type != "xterm":
            return False
        self.sizes.append(term_size[:2])
        return True

    def shell_requested(self):
        return True

    def session_started(self):
        self.chan.write(b"fixture> ")

    def terminal_size_changed(self, width, height, pixwidth, pixheight):
        self.sizes.append((width, height))
        self.chan.write(b"resized\r\n")

    def data_received(self, data, datatype):
        self.chan.write(b"received " + data)
        if b"exit" in data:
            self.chan.exit(0)


class DeviceSSHServer(asyncssh.SSHServer):
    def __init__(self, fixture):
        self.fixture = fixture

    def begin_auth(self, username):
        return True

    def password_auth_supported(self):
        return True

    def validate_password(self, username, password):
        self.fixture.auth_attempts += 1
        return username == "operator" and password == "only-for-this-test"

    def session_requested(self):
        return DeviceCLI(self.fixture.sizes)


class JumpSSHServer(asyncssh.SSHServer):
    def __init__(self, fixture):
        self.fixture = fixture

    def begin_auth(self, username):
        return True

    def public_key_auth_supported(self):
        return True

    def validate_public_key(self, username, key):
        return username == "transit" and key == self.fixture.jump_identity.convert_to_public()

    def connection_requested(self, dest_host, dest_port, orig_host, orig_port):
        self.fixture.forwarded.append((dest_host, dest_port))
        return dest_host == "127.0.0.1" and dest_port in (self.fixture.device_port, self.fixture.telnet_port)


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sizes, self.forwarded = [], []
        self.auth_attempts = 0
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.jump_identity = asyncssh.generate_private_key("ssh-ed25519")
        identity = self.dir / "jump-key"
        identity.write_bytes(self.jump_identity.export_private_key())
        device_host = asyncssh.generate_private_key("ssh-ed25519")
        jump_host = asyncssh.generate_private_key("ssh-ed25519")

        async def listen(server, host_key):
            listener = await asyncssh.listen("127.0.0.1", 0, server_factory=lambda: server(self),
                                             server_host_keys=[host_key], encoding=None, line_editor=False)
            self.addAsyncCleanup(listener.wait_closed)
            self.addCleanup(listener.close)
            return listener.sockets[0].getsockname()[1]

        self.device_port = await listen(DeviceSSHServer, device_host)
        self.jump_port = await listen(JumpSSHServer, jump_host)
        self.connections = asyncio.Queue()

        async def accept_telnet(reader, writer):
            await self.connections.put((reader, writer))

        listener = await asyncio.start_server(accept_telnet, "127.0.0.1", 0)
        self.addAsyncCleanup(listener.wait_closed)
        self.addCleanup(listener.close)
        self.telnet_port = listener.sockets[0].getsockname()[1]

        def trust(port, key):
            path = self.dir / f"hosts-{port}"
            path.write_bytes(f"[127.0.0.1]:{port} ".encode() + key.export_public_key())
            return path

        self.known_hosts = trust(self.device_port, device_host)
        self.jump = {"host":"127.0.0.1", "port":self.jump_port, "username":"transit",
                     "identity_file":str(identity), "known_hosts":str(trust(self.jump_port, jump_host))}

    async def ssh(self, jump=None, **options):
        args = dict(host="127.0.0.1", port=self.device_port, protocol="ssh", username="operator",
                    password="only-for-this-test", cols=93, rows=32, known_hosts=self.known_hosts, jump=jump)
        args.update(options)
        return await open_terminal(**args)

    async def telnet(self, jump=None):
        terminal = await open_terminal(host="127.0.0.1", port=self.telnet_port, protocol="telnet",
                                       cols=80, rows=24, jump=jump)
        self.addAsyncCleanup(terminal.close)
        reader, writer = await asyncio.wait_for(self.connections.get(), 3)
        self.addAsyncCleanup(writer.wait_closed)
        self.addCleanup(writer.close)
        return terminal, reader, writer

    async def test_ssh_pty_login_and_resize_direct_and_via_jump(self):
        for jump in (None, self.jump):
            term = await self.ssh(jump)
            try:
                self.assertIn(b"fixture>", await read_until(term, b"> "))
                self.assertEqual(self.sizes[-1], (93, 32))
                await term.resize(120, 55)
                await read_until(term, b"resized\r\n")
                self.assertEqual(self.sizes[-1], (120, 55))
                await term.write(b"show status\r")
                self.assertIn(b"received show status\r", await read_until(term, b"status\r"))
                await term.write(b"exit\r")
                await read_until(term, b"exit\r")
                self.assertEqual(await asyncio.wait_for(term.read(), 2), b"")
            finally:
                await term.close()
        self.assertEqual(self.forwarded, [("127.0.0.1", self.device_port)])

    async def test_host_key_checks_both_hops_and_device_login(self):
        wrong = self.jump["known_hosts"]
        with self.assertRaises(asyncssh.HostKeyNotVerifiable):
            await self.ssh(known_hosts=wrong)
        with self.assertRaises(JumpConnectionError) as failed_jump:
            await self.ssh({**self.jump, "known_hosts":self.known_hosts})
        self.assertEqual(public_error(failed_jump.exception), "SSH host key for the jump host could not be verified.")
        self.assertEqual(self.auth_attempts, 0)
        self.assertFalse(self.forwarded)
        with self.assertRaises(asyncssh.PermissionDenied):
            await self.ssh(password="incorrect")
        self.assertGreater(self.auth_attempts, 0)

    async def test_cancel_ssh_open_closes_partial_jump_channel(self):
        # The approved target accepts TCP but never sends an SSH identification string.
        opening = asyncio.create_task(self.ssh(self.jump, port=self.telnet_port))
        reader, writer = await asyncio.wait_for(self.connections.get(), 3)
        try:
            self.assertTrue((await asyncio.wait_for(reader.readline(), 3)).startswith(b"SSH-"))
            opening.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await opening
            self.assertEqual(await asyncio.wait_for(reader.read(), 3), b"")
        finally:
            opening.cancel()
            await asyncio.gather(opening, return_exceptions=True)
            writer.close()
            await writer.wait_closed()

    async def test_telnet_direct_and_via_jump(self):
        for jump in (None, self.jump):
            term, reader, writer = await self.telnet(jump)
            negotiation = bytes((IAC, WILL, SGA, IAC, DO, TTYPE, IAC, DO, NAWS, IAC, DO, 35,
                                 IAC, SB, TTYPE, 1, IAC, SE))
            # Deliberately split inside a negotiation command and a subnegotiation.
            read = asyncio.create_task(read_until(term, b"Username: "))
            for part in (negotiation[:1], negotiation[1:-2], negotiation[-2:] + b"Username: "):
                writer.write(part)
                await writer.drain()
                await asyncio.sleep(0)
            self.assertEqual(await read, b"Username: ")
            expected = bytes((IAC, DO, SGA, IAC, WILL, TTYPE, IAC, WILL, NAWS, IAC, SB, NAWS,
                              0, 80, 0, 24, IAC, SE, IAC, WONT, 35, IAC, SB, TTYPE, 0)) + b"xterm" + bytes((IAC, SE))
            self.assertEqual(await asyncio.wait_for(reader.readexactly(len(expected)), 3), expected)
            await term.write(b"example\r")
            self.assertEqual(await reader.readexactly(9), b"example\r\n")
            await term.resize(255, 40)
            expected = bytes((IAC, SB, NAWS, 0, IAC, IAC, 0, 40, IAC, SE))
            self.assertEqual(await reader.readexactly(len(expected)), expected)
            writer.write(b"line\r")
            await writer.drain()
            self.assertEqual(await term.read(), b"line\r")
            writer.write(b"\x00" + bytes((IAC, DO, BINARY, IAC, IAC)) + b"!")
            await writer.drain()
            self.assertEqual(await read_until(term, b"!"), b"\xff!")
            await term.write(b"\r\xff")
            self.assertEqual(await reader.readexactly(6), bytes((IAC, WILL, BINARY)) + b"\r\xff\xff")
            await term.close()
            self.assertEqual(await asyncio.wait_for(reader.read(1), 2), b"")
        self.assertEqual(self.forwarded, [("127.0.0.1", self.telnet_port)])
