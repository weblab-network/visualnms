# Run the VisualNMS campus demo

The optional demo creates six FRR routers, four LL2S switches and five Alpine PCs on your Linux host. VisualNMS follows LLDP neighbors from R1 over SNMP and starts graphing live interface traffic. A hidden Frame Relay switch connects the three WAN routers. Forwarding, routing and discovery run on the local devices.

## Start the demo

Use a native Linux amd64 host or VM with rootful Docker Engine, its local Unix socket, and Docker's standard root user mapping. The launcher sets up the campus inside Linux network namespaces. On Debian 12 or a newer Debian/Ubuntu host with Docker Engine installed, run the following commands to install the host tools and load the kernel modules.

```sh
sudo apt-get install make iproute2 iputils-ping util-linux snmp python3-aiohttp python3-asyncssh kmod
sudo modprobe tun
sudo modprobe openvswitch
sudo modprobe vrf
sudo make up DEMO=1
```

Leave the command running. After the launcher reports the viewer is ready, open [the campus map](http://127.0.0.1:18769/). First startup fetches three public images and waits for IS-IS and the switch tree to converge. The demo generates its own read-only SNMP community and inventory for each run.

`sudo make demo` starts the same campus. For a different port, use `sudo make demo DEMO_PORT=18770`. For a remote Linux host, forward the port with `ssh -N -L 18769:127.0.0.1:18769 user@your-host` and open the same URL locally. Press **Ctrl+C in the launcher terminal** to remove this run's containers, volumes, network and temporary files. The cached images can be reused for the next run. The separate monitor for your own devices starts with `make up`. [Self-hosting guide](self-hosting.md)

For a build ahead of time, run `make build DEMO=1` with Docker access. That builds the monitor image, fetches the three demo images and builds local FRR/LL2S image layers with the SSH and Telnet server packages. Allow Internet access for the first image build. Use `make demo-images` to prepare only the demo dependencies. The demo launcher runs on the Linux host so it can enter the disposable device namespaces. The browser-facing viewer serves on loopback as the unprivileged nobody user. Docker Desktop and remote Docker daemons cannot supply these same host namespaces.

## Open a device terminal

When the map appears, run `sudo make demo-login` in a second terminal on the host. It shows the current access mode and the username and password for that mode. For a custom port use `sudo make demo-login DEMO_PORT=18770`.

Select one of the six routers or four switches in the web UI and choose **SSH** or **Telnet**. Sign in with the displayed credentials. SSH checks the device key enrolled for this run. Both protocols connect through the device's management IP inside the demo network. Try `show version` in either terminal.

### Visitor and maintenance access

The demo starts in **read-only** mode. The visitor account offers a limited set of operational `show` commands. Type `help` to list the available commands for the current device. Share this account with people exploring the campus.

**Full** mode enables a separate maintenance login with native FRR or LL2S configuration commands. The visitor account keeps its read-only permissions. Use `sudo make demo-login ROLE=observer` to retrieve the visitor login in either mode. To start directly in maintenance mode, use `sudo make demo DEMO_ACCESS=full` or `sudo make up DEMO=1 DEMO_ACCESS=full`. Both launch commands also accept `DEMO_ACCESS=read-only`.

To change a running campus, run `sudo make demo-access MODE=full`, then `sudo make demo-login` to retrieve the maintenance login. When finished, run `sudo make demo-access MODE=read-only`. This closes existing maintenance sessions and disables the maintenance login. The topology and device configuration survive the mode change. For an alternate port add `DEMO_PORT=18770` to each command. The launcher generates credentials for each new campus and removes them at shutdown.

LL2S holds one native configuration lock per switch. In full mode, close the first maintenance session before opening a second one on that switch. Exiting the native CLI ends the device login.

To check the terminals with Playwright, leave the demo running and run `sudo env PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node lab/frame_relay/terminal_smoke.cjs --mode read-only` on the host with Chromium installed for Playwright. For maintenance mode, close any sessions on SW1 and use `--mode full`. The check signs into R1 and SW1 over each protocol, checks the active permissions, runs `show version` and closes the sessions. Add `--all-devices` to cover all ten routers and switches. Set `VISUALNMS_URL` in the same `env` command for a custom loopback port.

## Explore the map

- The initial physical view discovers **10 infrastructure devices and 14 links**. Turn on **Interfaces** to see both ends of each link. Select a link to graph its IF-MIB counters.
- Select **R1**, **R2** or **R3** in **Devices** to see ANSI Annex D LMI enquiries and replies, each local DLCI and its directional frame counters. Select the R1–R2 link to see DLCI 120 at R1 and DLCI 110 at R2.
- Turn on **Logical layer** for five customer attachments and three local VRF instances. The demo enriches the SNMP map with interface and VRF evidence from its Linux routers.
- **Classic ports** recreates the original layout of 24 objects and 28 connections. Six of its leaves represent enabled switch interfaces where no neighbor was discovered. Each leaf includes the original port label and the corresponding LL2S interface.

The WAN carries Q.922 frames and ANSI Annex D LMI on three isolated UDP access lines. The Frame Relay switch translates the DLCIs for each PVC. FRR uses a separate bridged Ethernet interface per PVC, runs IS-IS and advertises its loopback. The switches run RSTP across VLANs 39, 49 and 100. [RFC 2427 Ethernet encapsulation](https://www.rfc-editor.org/rfc/rfc2427.html#section-4.2)

## Images and architecture

The launcher uses pinned public image digests for Weblab FRR 10.7.1-wl1 with LLDP/SNMP, LL2S 0.2.0-ovs-rstp1 and Alpine 3.23. Subsequent launches can run offline once both the pinned images and the local SSH/Telnet layers are cached. The distributed FRR and LL2S digests are Linux amd64. For an ARM64 experiment, first build the native Weblab FRR and LL2S variants on the target host, then supply their local tags. The full campus has been tested on native amd64. [Weblab's ARM64 build guide](https://github.com/weblab-network/weblab/blob/main/docs/arm64.md)

```sh
sudo env DEMO_FRR_IMAGE=weblab-frr:10.7.1-wl1-arm64 \
  DEMO_LL2S_IMAGE=ll2s:0.2.0-ovs-rstp1-arm64 make demo
```

## Verify protocol recovery

With the prerequisites installed, run the protocol checks against a separate disposable campus. The launcher fetches and uses the same pinned images.

```sh
sudo /usr/bin/python3 lab/frame_relay/demo.py --verify
```

The verifier tests all six WAN paths and the Linux forwarding tables. It pauses R1 and checks that R2 and R3 keep their mutual PVC active and exchange packets. It stops and restarts the Frame Relay switch, checks LMI withdrawal and IS-IS recovery, and removes the instance after the final forwarding test.
