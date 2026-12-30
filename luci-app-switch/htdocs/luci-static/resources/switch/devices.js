'use strict';
'require baseclass';

/*
 * Switch descriptions. This file is DATA: adding a device means adding one
 * entry to DEVICES, keyed by its OpenWrt board name (`ubus call system board`,
 * field "board_name"). Drawing lives in faceplate.js, live state in the view.
 *
 *   size   [w, h] of the front panel, scaled to page width. Port shapes have a
 *          fixed size (RJ45 84 x 68, SFP 91 x 62), so pick w = 6.55 x the real
 *          width in mm to get true proportions.
 *   ports  blocks of identical ports; housing, LEDs and numbers are included:
 *            type        'rj45' or 'sfp' (see PORT_TYPES in faceplate.js)
 *            x, y        top-left corner of the first jack / cage
 *            cols, rows  block shape (default 1 x 1)
 *            first       number of the first port. Ports count DOWN each
 *                        column, then right: 1,3,5.. above 2,4,6..
 *            devs        explicit netdev names in that same order, instead of
 *                        `first`, for anything numbered or named differently
 *            suffix      appended to the printed number, e.g. 'F' for "25F"
 *            full,       Mbps for a green / amber speed LED, if they differ
 *            reduced     from the type's default (e.g. 2500/1000 for 2.5G)
 *            dx, dy      port spacing, if it differs from the type's default
 *   decor  optional extras, drawn first, in order:
 *            { kind: 'rect',    x, y, w, h, fill, stroke }
 *            { kind: 'text',    x, y, text, size, anchor }   anchor as in SVG
 *            { kind: 'line',    d }            SVG path data
 *            { kind: 'dot',     x, y, fill }   x/y = centre
 *            { kind: 'led',     x, y, led, fill }   a live system LED: `led` is
 *                        its name in /sys/class/leds, `fill` its lit colour
 *            { kind: 'console', x, y }         an RJ45 jack, never lit
 */
var DEVICES = {
	/* 330 x 44 mm front, positions measured from a straight-on photo */
	'linksys,lgs328c': {
		size: [2160, 290],
		decor: [
			{ kind: 'rect', x: 1,    y: 1,    w: 2158, h: 288, fill: '#1c1d1f', stroke: '#0e0f10' },
			{ kind: 'rect', x: 20,   y: 26,   w: 2120, h: 238, stroke: '#34363a' },
			{ kind: 'rect', x: 20,   y: 26,   w: 429,  h: 238, fill: '#1a62b3' },
			{ kind: 'text', x: 42,   y: 58,   text: 'LGS328C', size: 22, anchor: 'start' },
			{ kind: 'text', x: 432,  y: 58,   text: '24-PORT GIGABIT SWITCH', size: 15, anchor: 'end' },
			{ kind: 'console', x: 248, y: 145 },
			{ kind: 'text', x: 290,  y: 250,  text: 'CONSOLE' },
			{ kind: 'led',  x: 372,  y: 153,  led: 'green:power', fill: '#39e639' },
			{ kind: 'text', x: 383,  y: 153,  text: 'POWER', anchor: 'start' },
			{ kind: 'led',  x: 372,  y: 182,  led: 'amber:fault', fill: '#ffb000' },
			{ kind: 'text', x: 383,  y: 182,  text: 'FAULT', anchor: 'start' },
			{ kind: 'dot',  x: 372,  y: 211,  fill: '#111214' },
			{ kind: 'text', x: 383,  y: 211,  text: 'RESET', anchor: 'start' },
			/* which LED is which */
			{ kind: 'line', d: 'M1555 14 H1568 V62' },
			{ kind: 'text', x: 1550, y: 15,   text: 'SPEED', anchor: 'end' },
			{ kind: 'line', d: 'M1644 14 H1631 V62' },
			{ kind: 'text', x: 1649, y: 15,   text: 'LINK/ACT', anchor: 'start' },
			{ kind: 'line', d: 'M1994 107 H2005 V130' },
			{ kind: 'text', x: 1989, y: 108,  text: 'SPEED', anchor: 'end' },
			{ kind: 'line', d: 'M2053 107 H2043 V130' },
			{ kind: 'text', x: 2058, y: 108,  text: 'LINK/ACT', anchor: 'start' },
			{ kind: 'line', d: 'M1697 242 V255 H1818 M1953 255 H2074 V242' },
			{ kind: 'text', x: 1885, y: 256,  text: '1 Gbps / 10 Gbps' }
		],
		ports: [
			{ type: 'rj45', first: 1,  x: 494,  y: 71, cols: 6, rows: 2 },
			{ type: 'rj45', first: 13, x: 1101, y: 71, cols: 6, rows: 2 },
			{ type: 'sfp',  first: 25, x: 1700, y: 172, cols: 4, suffix: 'F' }
		]
	}
};

/* Unknown board: a plain faceplate built from the lanN netdevs that exist, so
   the page is useful before anyone has described the device. Copper and SFP
   can't be told apart from here, so every port is drawn as RJ45. */
function genericDevice(ifnames) {
	var devs = ifnames.filter(function (n) { return (/^lan\d+$/).test(n); })
		.sort(function (a, b) { return a.slice(3) - b.slice(3); });
	if (!devs.length) return null;

	var rows = devs.length > 8 ? 2 : 1;
	var cols = Math.ceil(devs.length / rows);
	/* keep a minimum width so a 5-port switch isn't blown up to page width */
	var w = Math.max(cols * 92 + 110, 1600), h = rows === 2 ? 290 : 190;
	return {
		generic: true,
		size: [w, h],
		decor: [ { kind: 'rect', x: 1, y: 1, w: w - 2, h: h - 2, fill: '#1c1d1f', stroke: '#0e0f10' } ],
		ports: [ { type: 'rj45', devs: devs, x: 60, y: 71, cols: cols, rows: rows } ]
	};
}

return baseclass.extend({
	/* description for a board, a generic one for unknown boards, or null when
	   there is nothing to draw */
	lookup: function (boardName, ifnames) {
		return DEVICES.hasOwnProperty(boardName) ? DEVICES[boardName] : genericDevice(ifnames || []);
	}
});
