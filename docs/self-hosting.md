# Monitor your own network

Run VisualNMS on a Linux host that can reach the management addresses of your devices. The monitor uses the host's routing table for SNMP and any enabled device terminals. Its HTTP and WebSocket listener binds to `127.0.0.1:18766`. The [companion campus demo](https://github.com/weblab-network/visualnms-demo) creates its own network.

## Configure discovery

From a fresh clone, use Bash to create a local configuration directory. The service runs as UID 65532. The group setting lets it read configuration owned by your operating system account.

```sh
install -d -m 0750 config
install -m 0640 examples/inventory.json config/inventory.json
touch config/snmp-community
chmod 0640 config/snmp-community
printf 'VISUALNMS_CONFIG_GID=%s\n' "$(stat -c %g config)" >> .env
```

Edit `config/inventory.json`. Replace the example addresses with your device management IPv4 addresses, use the hostnames advertised by LLDP or CDP, and choose one listed device as the discovery seed. Configure the devices to accept read-only SNMPv2c from the VisualNMS host, then put their shared read community on a single line in `config/snmp-community`. The two files and the directory must grant the configured group read access, with search permission on the directory.

Discovery follows observed neighbors from the seed and polls devices in the inventory. The example starts in monitoring mode with terminal access disabled. The optional `target` and `port` fields on a device select a different IPv4 endpoint or UDP port for SNMP. The `ip` field continues to identify the device.

## Build and open the monitor

```sh
docker compose up -d --build
```

Open [VisualNMS on this host](http://localhost:18766/). From another computer, forward the port over SSH, then open the same address in its browser.

```sh
ssh -N -L 18766:127.0.0.1:18766 operator@nms-host
```

If the port is in use, set `VISUALNMS_PORT` in `.env` and run `docker compose up -d` to recreate the service. For an inventory, key or community change, run `docker compose restart monitor`. View the service log with `docker compose logs monitor`, and stop it with `docker compose down`. The map and recent traffic samples rebuild from device observations on each start.

The standalone Compose command `docker-compose` can also run this project. A source-only Docker build from the repository root uses `docker build -t visualnms-monitor:local -f Dockerfile preview`.

## Enable device terminals

To enable SSH, place a verified OpenSSH host-key file in `config/device_known_hosts` with the same group-read permissions as the inventory. Set the following fields in the inventory’s `access` object and restart the monitor.

```json
{
  "mode": "production",
  "protocols": ["ssh"],
  "knownHosts": "/etc/visualnms/device_known_hosts"
}
```

The terminal button appears when its device answers discovery. The browser prompts for the device login. Each device can narrow the enabled protocols with `accessProtocols` or set a custom TCP port with `accessPorts`. Adding `telnet` enables cleartext Telnet on the device leg. For jump-host configuration and sharing the UI through an authenticated HTTPS reverse proxy, see [device access](../preview/DEVICE-ACCESS.md).
