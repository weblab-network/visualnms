# VisualNMS

VisualNMS discovers routers and switches from a configured SNMP seed, maps LLDP and CDP neighbors, and graphs live traffic in both directions on each link. Select a device to inspect its interfaces or open an in-band terminal while watching the map.

## Monitor your network

1. Clone the repository on a Linux host with Docker Engine and IP reachability to your devices.
2. Follow the [inventory and SNMP setup](docs/self-hosting.md#configure-discovery) to set the seed, management addresses and read-only SNMPv2c community.
3. Run `make up` and open [VisualNMS on localhost:18766](http://127.0.0.1:18766/).

The default deployment starts one monitor. Network devices supply discovery and traffic data. Browsers receive updates over WebSockets. You can enable SSH or Telnet terminals and configure a jump host for device management. [Self-hosting guide](docs/self-hosting.md) · [Device access](preview/DEVICE-ACCESS.md)

## Try a sample network

The [VisualNMS campus demo](https://github.com/weblab-network/visualnms-demo) provisions a disposable FRR and LL2S network and opens it in the same monitor. Its classic map recreates the network from the [original VisualNMS standalone demo](https://visualnms.com/standalone/).

VisualNMS is published under the [MIT License](LICENSE). Bundled components retain their [third-party notices](THIRD_PARTY.md).
