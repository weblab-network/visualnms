# Third-party components

## Bundled browser terminal

VisualNMS serves its terminal assets locally. The following files are distributed from the published npm packages, together with their original notices.

| Component | Packaged files | License and source |
| --- | --- | --- |
| `@xterm/xterm` 5.5.0 | `preview/web/terminal-assets/xterm.js` and `xterm.css` | [MIT license](preview/web/terminal-assets/xterm-LICENSE) · [Source](https://github.com/xtermjs/xterm.js/tree/5.5.0) |
| `@xterm/addon-fit` 0.10.0 | `preview/web/terminal-assets/addon-fit.js` | [MIT license](preview/web/terminal-assets/addon-fit-LICENSE) · [Source](https://github.com/xtermjs/xterm.js/tree/5.5.0/addons/addon-fit) |

## Runtime packages and demo images

The monitor uses Python, aiohttp, AsyncSSH and the Net-SNMP command-line tools. Each retains its upstream license and package notices. [aiohttp](https://github.com/aio-libs/aiohttp) · [AsyncSSH](https://github.com/ronf/asyncssh) · [Net-SNMP](https://www.net-snmp.org/about/license.html)

The optional demo runs separate Weblab FRRouting, LL2S and Alpine images. Their packages and notices travel with those images. The Weblab FRRouting project documents its build, patches and corresponding sources. LL2S documents its switching implementation and separate Open vSwitch dependency. [Weblab FRRouting](https://github.com/weblab-network/weblab/tree/main/packaging/frr) · [LL2S](https://github.com/weblab-network/ll2s) · [Alpine Linux](https://www.alpinelinux.org/)

The demo builds its SSH and Telnet device images locally from Alpine packages. OpenSSH provides the SSH server, BusyBox provides the Telnet daemon and login program, and OpenDoas runs the observer’s permitted device queries and starts the native LL2S CLI for maintenance. [OpenSSH](https://www.openssh.com/portable.html) · [BusyBox](https://busybox.net/) · [OpenDoas](https://github.com/Duncaen/OpenDoas)
