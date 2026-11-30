# VisualNMS

VisualNMS discovers a network from an SNMP seed and draws the links that devices report over LLDP or CDP. Select a link to graph traffic in both directions. Open a device’s SSH or Telnet terminal over the map while you watch the network.

![VisualNMS showing a discovered campus, the R1–R2 traffic graph and R1's Frame Relay circuits](docs/campus.png)

## Try the included network

On an x86-64 Linux host, install Docker Engine and the [demo prerequisites](docs/demo.md#start-the-demo), then run:

```sh
git clone https://github.com/weblab-network/visualnms.git
cd visualnms
sudo make demo
```

Open [the demo on localhost:18769](http://localhost:18769/) when the launcher reports that the viewer is ready. The demo creates six FRR routers, four LL2S switches and five Alpine PCs. It brings up IS-IS, switching and the customer endpoints before opening the viewer. Select R1 to inspect a live Frame Relay circuit, or select **Classic ports** to reproduce the original VisualNMS map. Open **SSH** or **Telnet** on a router or switch and run `show version` with the read-only observer login. Run `sudo make demo-login` on the demo host for the current credentials. For maintenance, `sudo make demo-access MODE=full` enables a separate configuration account on the running devices. Use `MODE=read-only` when finished to end maintenance access and keep the running configuration. [Linux prerequisites, image downloads and cleanup](docs/demo.md)

## Monitor your own devices

Build the monitor with `make build`. Configure an inventory and a read-only SNMP community, then use `make up`. Open [the monitor on localhost:18766](http://localhost:18766/). VisualNMS follows neighbors within the configured inventory and shares live updates with browsers over WebSockets. In-band terminals are optional and can use a jump host. [Self-hosting guide](docs/self-hosting.md) · [Device access](preview/DEVICE-ACCESS.md)

The demo is opt-in. Use `make build DEMO=1` to prepare its images and `sudo make up DEMO=1` to provision the network.

## About VisualNMS

This is the modern edition of VisualNMS. Its map, discovery and live link graphs grew out of the [original standalone demo](https://visualnms.com/standalone/). The included network uses the FRR and LL2S images from [Weblab.Network](https://weblab.network/).

VisualNMS is published under the [MIT License](LICENSE). Bundled components have their own [third-party notices](THIRD_PARTY.md).
