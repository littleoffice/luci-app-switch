# luci-app-switch

A minimal, **read-only** LuCI dashboard for OpenWrt 25.x: a live switch
faceplate plus compact system / time / device / resource cards. Drawn for the
Linksys LGS328C (RTL9301, 24x copper + 4x 10G SFP+); any other switch gets a
generic faceplate until you [describe it](#adding-a-device).

![preview](screenshots/overview.png)

## Live link state on the faceplate

The faceplate is SVG drawn in the browser from a short description of the
device. Each port shows:

- **Jack**: solid green with link, black when empty, red when administratively
  disabled. An SFP module that is inserted but has no link is grey.
- **Speed LED** (left): green at the port's top speed, amber one step down (1G /
  100M on copper, 10G / 1G on SFP+), off below that.
- **Link LED** (right): green with link.

Link state comes from the read-only `network.device status` ubus call and
refreshes every 5 seconds. The console jack is decoration.

The power and fault LEDs show what the kernel is driving them with
(`/sys/class/leds`), including blinking. OpenWrt itself only lights the fault LED
in failsafe mode; assign it a trigger under System -> LED Configuration to use it
for something else.

Want a look without flashing anything? Open `faceplate_demo.html` in a browser.
It runs the package's real code against mock data; click ports to toggle their
link, or pick an undescribed switch to see the generic faceplate.

## Where does a VLAN go?

Pick a VLAN in the list at the top right of the faceplate to see its member ports:
light blue with a **U** where it leaves untagged, light yellow with a **T**
where it is tagged, dark where the port isn't a member. The LEDs keep showing
link and speed. The list holds the VLANs that exist on the switch's ports right
now; **Port status** goes back to the normal view.

![VLAN view](screenshots/vlan.png)

## Hovering a port

Hover (or keyboard-focus) any port for a small status card showing:

- **Status** — Connected / No link / Disabled, with a colored indicator.
- **Speed** — negotiated speed and duplex (e.g. `1 Gbps · full duplex`), from
  `network.device status`.
- **Temp** *(SFP ports only)* — the transceiver's module temperature read from
  its DDM, e.g. `41.8 °C`. Passive DACs have no sensor and show `—`.
- **VLANs** — the port's live VLAN membership in compact form: each VLAN ID is
  followed by its flags, where **P** = primary (PVID), **T** = tagged, **U** =
  untagged. For example `1 PU, 10 T, 20 T`, or `none`. Ranges show as
  `100–110 T`. (A key for P/T/U is shown in the faceplate legend.)

VLAN data is the **live kernel bridge table** (`bridge -j vlan show`) and SFP
temperature is the **live module DDM** (`ethtool -m`), not `/etc/config` — both
reflect what is actually present right now. Link/VLAN refresh on a 5-second
poll; SFP temperature on a slower 15-second poll (it changes slowly and costs a
small I²C read). An open card stays current.

## Safety: what this package does and does not touch

This is a prototype meant to be safe to drop onto a production switch.

- **No configuration is read or written.** The view talks to read-only ubus
  methods only: `system board`, `system info`, `network.device status`, plus a
  bundled read-only helper (`dashboard cpu` / `dashboard storage` /
  `dashboard vlans` / `dashboard sfp` / `dashboard leds`). None of them touch `/etc/config/*`.
- **The bundled helper takes no parameters.** `/usr/libexec/rpcd/dashboard`
  only reads `/proc/stat` (CPU%), runs `df` on a fixed mount list (storage),
  runs `bridge -j vlan show` (live VLAN membership from the kernel, *not*
  `/etc/config`), and runs `ethtool -m` to read SFP module diagnostics (the
  read-only transceiver EEPROM/DDM). There is no input to inject and nothing it
  can write.
- **The ACL grants read access only** (`root/usr/share/rpcd/acl.d/...`). There
  are no `write` grants, so this package adds no way to change anything.
  (A root login in LuCI still has the write access that LuCI itself and other
  packages grant; this package doesn't use it.)
- **It installs static files only**, under `/www/...`, `/usr/share/luci/menu.d`
  and `/usr/share/rpcd/acl.d`. No `uci-defaults` script runs, nothing in
  `/etc/config` is created or modified, and your existing config, VLANs, and
  port setup are left exactly as they are. (The package depends on `ip-bridge`
  and `ethtool`, which provide the read-only `bridge` and `ethtool` tools;
  installing them does not alter any configuration.)
- **It adds a new menu entry** (Status -> Dashboard) and does **not** change the
  default landing page. Removal is clean (`apk del`).

## Build

You need Docker (23 or newer) or Podman, and internet access. From the directory
with the `Dockerfile`:

```sh
docker build -o output .
# -> output/luci-app-switch-0.10.2-r1.apk
```

With Podman, run `podman build -o output .` instead. The build runs in the
official [OpenWrt SDK image](https://hub.docker.com/r/openwrt/sdk). It
fetches the feeds and compiles the LuCI build dependencies, so it takes a while;
after a change to the package that part runs again, but the image is only
downloaded once.

The package is architecture-independent (`PKGARCH=all`), so the same `.apk` works
on any 25.12.x device. To build with a different SDK anyway:

```sh
docker build -o output --build-arg OPENWRT_VERSION=25.12.5 --build-arg TARGET=x86-64 .
```

To see the full compiler output, add `--progress=plain` (Docker only; Podman
always shows it).

### Without containers

`build.sh` does the same on a Debian/Ubuntu host. As root it installs its own
prerequisites. Run it from the directory that contains it:

```sh
sudo ./build.sh
```

## Install on the switch

Copy the `.apk` over and install it. Because it is unsigned, allow untrusted:

```sh
scp output/luci-app-switch-*.apk root@<switch>:/tmp/
ssh root@<switch> 'apk add --allow-untrusted /tmp/luci-app-switch-*.apk'
```

The VLAN and SFP-temperature features need the `bridge` and `ethtool` tools, so
the package depends on `ip-bridge` and `ethtool`. `apk` pulls them from the
device's package repo automatically if the switch has network access. If it is
offline, install them first (or copy their `.apk`s over alongside this one);
otherwise the dashboard still works and just shows VLANs as `none` and SFP
temperature as `—`.

Because the rpcd helper exposes new methods (CPU%, storage, VLANs, SFP temp),
restart rpcd once after installing so they register:

```sh
ssh root@<switch> '/etc/init.d/rpcd restart'
```

Then open LuCI and go to **Status -> Dashboard**. (Clear the browser cache or
hard-reload if the menu entry does not appear immediately.)

Uninstall:

```sh
ssh root@<switch> 'apk del luci-app-switch'
```

## Adding a device

An unknown board gets a generic faceplate with every `lanN` netdev drawn as a
copper port. To draw it properly, add an entry to `DEVICES` in
`htdocs/luci-static/resources/switch/devices.js`, keyed by the `board_name` that
`ubus call system board` prints. For example, 8x 2.5G copper plus 2x SFP+:

```js
'vendor,model': {
	size: [1500, 190],
	decor: [ { kind: 'rect', x: 1, y: 1, w: 1498, h: 188, fill: '#1c1d1f' } ],
	ports: [
		{ type: 'rj45', first: 1, x: 60, y: 71, cols: 8, full: 2500, reduced: 1000 },
		{ type: 'sfp',  first: 9, x: 900, y: 74, cols: 2 }
	]
}
```

The comment at the top of that file documents every field, including `devs` for
netdevs that aren't named or numbered in the usual order.

| File (under `htdocs/luci-static/resources/`) | Job |
| --- | --- |
| `switch/devices.js` | What each switch looks like (data only) |
| `switch/faceplate.js` | Draws it; port types and colours live here |
| `view/dashboard/overview.js` | Fetches live data, hover card, info cards |

After changing any of them, run `tools/build-demo.py` to refresh the demo.

## Deliberately deferred (not in this prototype)

- **Quick-launch buttons** — easy to add later as plain anchor links to existing
  LuCI pages; left out to keep the first cut purely informational.
- **Editable System Name / Location / Contact** — would require a write path and
  an ACL `write` grant, which this prototype intentionally avoids.
- **Device Locator LED** — hardware-dependent; would need to drive a writable
  entry under `/sys/class/leds/`. Verify availability before adding.

## License

Copyright 2026 littleoffice. Licensed under the [Apache License 2.0](LICENSE), the
same license LuCI uses.
