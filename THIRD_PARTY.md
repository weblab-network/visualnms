# Third-party components

## Bundled browser terminal

VisualNMS serves its terminal assets locally. The following files are distributed from the published npm packages, together with their original notices.

| Component | Packaged files | License and source |
| --- | --- | --- |
| `@xterm/xterm` 5.5.0 | `preview/web/terminal-assets/xterm.js` and `xterm.css` | [MIT license](preview/web/terminal-assets/xterm-LICENSE) · [Source](https://github.com/xtermjs/xterm.js/tree/5.5.0) |
| `@xterm/addon-fit` 0.10.0 | `preview/web/terminal-assets/addon-fit.js` | [MIT license](preview/web/terminal-assets/addon-fit-LICENSE) · [Source](https://github.com/xtermjs/xterm.js/tree/5.5.0/addons/addon-fit) |

## Runtime packages

The monitor uses Python, aiohttp, AsyncSSH and the Net-SNMP command-line tools. Each retains its upstream license and package notices. [aiohttp](https://github.com/aio-libs/aiohttp) · [AsyncSSH](https://github.com/ronf/asyncssh) · [Net-SNMP](https://www.net-snmp.org/about/license.html)
