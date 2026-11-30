# Monitor a network with VisualNMS

VisualNMS can run on a management host with a route to your devices. It discovers listed neighbors from a seed over SNMP, graphs their traffic, and opens SSH or Telnet in a floating terminal over the map. A production installation needs the collector and its bundled web assets. Weblab provides an optional emulated network for development.

## Start the collector

1. On Debian 12, install `snmp`, `python3-aiohttp` and `python3-asyncssh`. Run the collector as an unprivileged account with read access to its inventory, SNMP community and trusted public host keys.
2. Save an inventory such as the following in `/etc/visualnms/inventory.json`. Replace the example addresses and names with device management IPs and the hostnames reported in CDP or LLDP. The seed must be listed. Only listed devices that answer discovery are eligible for a terminal.

   ```json
   {
     "seed": "192.0.2.1",
     "interval": 5,
     "access": {
       "mode": "production",
       "protocols": ["ssh", "telnet"],
       "knownHosts": "/etc/visualnms/device_known_hosts"
     },
     "devices": [
       {"name": "R1", "ip": "192.0.2.1", "kind": "router", "accessProtocols": ["ssh"]},
       {"name": "SW1", "ip": "192.0.2.2", "kind": "switch", "accessProtocols": ["telnet"]}
     ]
   }
   ```

3. Put the read-only SNMPv2c community in `/etc/visualnms/snmp-community` with permissions restricted to the service account. Populate `device_known_hosts` with the SSH keys verified through your existing trusted management channel. Use OpenSSH known-hosts entries for the device IP, or `[ip]:port` for a nonstandard port. An unrecognized or changed SSH key stops the connection.
4. From the checkout, start the collector and open its port through an SSH tunnel from your workstation.

   ```sh
   /usr/bin/python3 preview/server.py --config /etc/visualnms/inventory.json \
     --community-file /etc/visualnms/snmp-community
   ```

   ```sh
   ssh -NL 18766:127.0.0.1:18766 operator@nms-host
   ```

   [Open the forwarded VisualNMS](http://localhost:18766/)

The icon beside a discovered device opens SSH when enabled, or Telnet on a Telnet-only device. Select or hover over a device to see every enabled method. Enter the device credentials when prompted. The SSH form supports a username and password. Telnet presents the device’s own login prompt and sends traffic in cleartext on the device leg. Minimizing a window keeps its session alive. Closing it disconnects.

Use **A−** and **A+** in the title bar to resize text in that terminal. Clicking the pixel size resets it to 13 px. **Keys** sends shortcuts such as Tab, the arrow keys, Ctrl+C and Cisco’s Ctrl+Shift+6. Wider windows also show Ctrl+C and Tab directly on the title bar.

Each device inherits `access.protocols`. A per-device `accessProtocols` list narrows that selection, and an empty list makes the device monitor-only. For an SSH-only deployment, use `"protocols": ["ssh"]`. Ports default to TCP 22 and 23. An inventory entry can set `"accessPorts": {"ssh": 2222}`. The SNMP `target` and UDP `port` overrides affect discovery only. Terminals always target the listed management IP. Browsers select a discovered device and protocol. The collector resolves the destination and opens the connection.

## Reach management IPs through a jump host

Add a `jump` object inside `access` to open terminal connections through a bastion. Its SSH account needs permission to forward TCP connections to the configured devices and ports. The collector still needs its own path to their SNMP endpoints.

```json
"jump": {
  "host": "bastion.example.net",
  "port": 22,
  "username": "visualnms-forward",
  "identityFile": "/etc/visualnms/bastion_identity",
  "knownHosts": "/etc/visualnms/bastion_known_hosts"
}
```

Give the service a dedicated, noninteractively usable identity for that bastion. Verify its host key independently and keep the private identity readable only by the service. Target SSH sessions also verify the device key and use the credentials the operator supplies. Systemd deployments can specify `credential:NAME` for host-key files or the jump identity and deliver them with `LoadCredential=`. Restart the collector after changing the inventory or a systemd credential.

## Share the UI through an authenticated HTTPS endpoint

The default listener is loopback for local access and SSH forwarding. On a shared host, set the exact HTTPS origin in the inventory (for example `"publicOrigin": "https://nms.example.net"`) and configure an authenticating reverse proxy on the collector host. Forward the UI, assets, telemetry and terminal WebSockets to port 18766. After authentication the proxy must overwrite `X-VisualNMS-User` with the authenticated identity. Every user admitted by this proxy can view the inventory and request its enabled terminals. The target device enforces its own login and privileges.

For Nginx, put the following map in the `http` context. Apply the location in the TLS virtual host for the configured origin. Supply an existing password file for authorized operators, or use your organization's authenticated proxy with equivalent header handling.

```nginx
map $http_upgrade $visualnms_connection {
    default upgrade;
    ''      close;
}

# In the TLS server block
location / {
    auth_basic "VisualNMS";
    auth_basic_user_file /etc/nginx/visualnms-users;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-VisualNMS-User $remote_user;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $visualnms_connection;
    proxy_read_timeout 1h;
    proxy_buffering off;
    proxy_pass http://127.0.0.1:18766;
}
```

## Local Weblab integration

An installation that also provides a same-origin Weblab workspace and an embedded-console gateway can set `access.mode` to `emulated` and give each mapped device its Weblab `consoleId`. Its **Device access** selector remembers the preferred method in this browser. In-band access connects to the management IP. The **Lab console** uses the Weblab transport, including while a guest is booting. For a standalone collector, choose production mode and configure the required in-band protocols.

The floating in-band terminal bundles xterm.js 5.5.0 and its fit addon 0.10.0. Their original notices accompany the assets. [xterm.js license](web/terminal-assets/xterm-LICENSE) · [Fit addon license](web/terminal-assets/addon-fit-LICENSE)
