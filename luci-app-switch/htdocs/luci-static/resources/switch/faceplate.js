'use strict';
'require baseclass';

/*
 * Draws a switch faceplate as SVG from a description in devices.js. Knows how
 * ports look, not which device it is drawing or where port state comes from.
 */

var SVG = 'http://www.w3.org/2000/svg';

var COLORS = {
	/* live state, also used by the legend */
	up:      '#86e29b',
	down:    '#0b0c0d',
	off:     '#f47c74',
	idle:    '#c6ccd2',   /* module inserted, but no link */
	untagged: '#b9e0fb',  /* VLAN view */
	tagged:  '#efe0a2',
	other:   '#0b0c0d',   /* VLAN view: not a member */
	full:    '#39e639',
	reduced: '#ffb000',
	unlit:   '#43474c',
	/* fixed parts */
	housing: '#8a9199',
	contact: '#8c7a45',
	metal:   '#8d939a',
	print:   '#d5d9de'
};

function el(tag, attrs, children) {
	var n = document.createElementNS(SVG, tag);
	for (var k in attrs) n.setAttribute(k, attrs[k]);
	(children || []).forEach(function (c) { n.appendChild(c); });
	return n;
}
function rect(x, y, w, h, attrs) {
	return el('rect', Object.assign({ x: x, y: y, width: w, height: h }, attrs));
}
function dot(x, y, fill) {
	return el('circle', { cx: x, cy: y, r: 5, fill: fill || COLORS.unlit });
}
function text(x, y, str, size, anchor) {
	var n = el('text', { x: x, y: y, fill: COLORS.print, 'font-size': size || 15,
		'text-anchor': anchor || 'middle', 'dominant-baseline': 'central', 'class': 'dash-print' });
	n.textContent = str;
	return n;
}

/* ---- jack artwork, in local coordinates with the origin at the top left ----
   The socket is one flat shape filled with the state colour. The detail on top
   of it is what you see looking into an EMPTY jack, so it is hidden whenever
   the fill is showing a state. */

/* RJ45, latch side up */
function rj45Socket() {
	return el('path', { fill: COLORS.down,
		d: 'M0 68 V27 H10 V17 H25 V2 H59 V17 H74 V27 H84 V68 Z' });
}
function rj45Contacts() {
	var d = '';
	for (var i = 0; i < 8; i++) d += 'M' + (21 + i * 6) + ' 50 V64 ';
	return el('path', { d: d, stroke: COLORS.contact, 'stroke-width': 2 });
}
function sfpSocket() {
	return rect(1, 1, 89, 60, { fill: COLORS.down, stroke: COLORS.metal, 'stroke-width': 2 });
}
function sfpLatch() {
	return rect(29, 55, 33, 5, { fill: COLORS.metal });
}

/*
 * w, h     size of one jack
 * dx, dy   default spacing between neighbours
 * pad      [x, y] the housing extends around a block of jacks
 * hit      [x, y, w, h] area that reacts to the mouse and gets the outline
 * label    [x, y] of the printed number
 * mark     [x, y] of the marker letter inside the jack
 * name     used in the legend
 * module   takes a transceiver, so the hover card shows its type/temperature
 * full,    default speed-LED thresholds in Mbps: green from `full`, amber from
 * reduced  `reduced`, off below
 */
var PORT_TYPES = {
	rj45: {
		w: 84, h: 68, dx: 91.6, dy: 93, pad: [13, 3], hit: [0, 0, 84, 68], label: [42, -17], mark: [42, 44],
		name: 'copper', module: false, full: 1000, reduced: 100,
		socket: rj45Socket, detail: rj45Contacts,
		leds: function () {
			return [ 0, 63 ].map(function (x) { return rect(x, 2, 21, 13, { fill: COLORS.unlit }); });
		}
	},
	sfp: {
		w: 91, h: 62, dx: 93.6, dy: 120, pad: [2, 2], hit: [0, 0, 91, 62], label: [45, -14], mark: [45, 32],
		name: 'SFP', module: true, full: 10000, reduced: 1000,
		socket: sfpSocket, detail: sfpLatch,
		leds: function () { return [ dot(25, -31), dot(63, -31) ]; }
	}
};

var DECOR = {
	rect: function (d) {
		return rect(d.x, d.y, d.w, d.h, { fill: d.fill || 'none',
			stroke: d.stroke || 'none', 'stroke-width': 2 });
	},
	text: function (d) { return text(d.x, d.y, d.text, d.size, d.anchor); },
	line: function (d) {
		return el('path', { d: d.d, fill: 'none', stroke: COLORS.print, 'stroke-width': 1.5 });
	},
	dot: function (d) { return dot(d.x, d.y, d.fill); },
	led: function (d) { return dot(d.x, d.y); },
	console: function (d) {
		return el('g', { transform: 'translate(' + d.x + ' ' + d.y + ')' }, [
			rect(-10, -5, 104, 95, { fill: COLORS.housing }), rj45Socket(), rj45Contacts()
		]);
	}
};

function drawHousing(b, type) {
	return rect(b.x - type.pad[0], b.y - type.pad[1],
		((b.cols || 1) - 1) * (b.dx || type.dx) + type.w + 2 * type.pad[0],
		((b.rows || 1) - 1) * (b.dy || type.dy) + type.h + 2 * type.pad[1],
		{ fill: COLORS.housing });
}

/* expand a port block into one record per port */
function expandPorts(b, type) {
	var out = [], cols = b.cols || 1, rows = b.rows || 1;
	for (var i = 0; i < cols * rows; i++) {
		var dev = b.devs ? b.devs[i] : 'lan' + (b.first + i);
		if (!dev) break;   /* odd port count: last column is not full */
		var row = i % rows;
		out.push({
			dev: dev,
			type: type,
			label: dev.replace(/^lan/, '') + (b.suffix || ''),
			full: b.full || type.full,
			reduced: b.reduced || type.reduced,
			x: b.x + Math.floor(i / rows) * (b.dx || type.dx),
			y: b.y + row * (b.dy || type.dy),
			/* stacked RJ45 blocks have their bottom row upside down */
			flip: type === PORT_TYPES.rj45 && rows > 1 && row === rows - 1
		});
	}
	return out;
}

function drawPort(p) {
	var t = p.type, leds = t.leds();
	p.speedLed = leds[0];
	p.linkLed = leds[1];
	p.socket = t.socket();
	p.detail = t.detail();
	p.hit = rect(t.hit[0], t.hit[1], t.hit[2], t.hit[3], { fill: 'none', 'class': 'dash-port-hit' });

	var jack = el('g', p.flip ? { transform: 'matrix(1 0 0 -1 0 ' + t.h + ')' } : {},
		[ p.socket, p.detail ].concat(leds));
	/* one-letter marker in the middle of the jack; outside the group above, so
	   that it is never upside down */
	p.mark = text(t.mark[0], p.flip ? t.h - t.mark[1] : t.mark[1], '', 26);
	p.mark.setAttribute('class', 'dash-print dash-mark');
	/* the hit area is on top of everything in the port, so moving between the
	   jack and its corner LEDs never counts as leaving it */
	p.node = el('g', {
		'class': 'dash-port', 'data-dev': p.dev, tabindex: 0, role: 'img',
		'aria-label': p.dev, transform: 'translate(' + p.x + ' ' + p.y + ')'
	}, [ jack, text(t.label[0], p.flip ? t.h - t.label[1] : t.label[1], p.label, 19), p.mark, p.hit ]);
	return p.node;
}

return baseclass.extend({
	colors: COLORS,

	/*
	 * Returns { node, ports, setPort, setLeds }.
	 *   node   the <svg>
	 *   ports  { netdev: port }, where port has its hit element, its type and
	 *          its full/reduced speed thresholds
	 *   onEnter(dev) / onLeave(dev) fire on hover and on keyboard focus
	 */
	create: function (device, onEnter, onLeave) {
		var ports = {}, leds = [];
		var svg = el('svg', { viewBox: '0 0 ' + device.size.join(' '),
			'class': 'dash-faceplate-svg', role: 'group', 'aria-label': 'Switch ports' });

		(device.decor || []).forEach(function (d) {
			var node = DECOR[d.kind](d);
			svg.appendChild(node);
			if (d.kind === 'led') {
				node.appendChild(el('title', {}));   /* native tooltip */
				leds.push({ node: node, name: d.led, fill: d.fill });
			}
		});
		device.ports.forEach(function (b) {
			var type = PORT_TYPES[b.type];
			svg.appendChild(drawHousing(b, type));
			expandPorts(b, type).forEach(function (p) {
				svg.appendChild(drawPort(p));
				ports[p.dev] = p;
				var enter = function () { onEnter(p.dev); };
				var leave = function () { onLeave(p.dev); };
				p.node.addEventListener('mouseenter', enter);
				p.node.addEventListener('mouseleave', leave);
				p.node.addEventListener('focus', enter);
				p.node.addEventListener('blur', leave);
			});
		});

		return {
			node: svg,
			ports: ports,
			/*
			 * state:
			 *   status   'up' | 'down' | 'off' | 'idle' (module without link), or
			 *            in the VLAN view 'untagged' | 'tagged' | 'other'
			 *   mark     letter to show in the jack, or ''
			 *   link     link LED lit
			 *   speed    'full' | 'reduced' | null (LED unlit)
			 *   label    text for screen readers
			 */
			setPort: function (dev, state) {
				var p = ports[dev];
				p.socket.setAttribute('fill', COLORS[state.status]);
				p.detail.setAttribute('visibility', state.status === 'down' ? 'inherit' : 'hidden');
				p.mark.textContent = state.mark;
				p.speedLed.setAttribute('fill', state.speed ? COLORS[state.speed] : COLORS.unlit);
				p.linkLed.setAttribute('fill', state.link ? COLORS.full : COLORS.unlit);
				p.node.setAttribute('aria-label', state.label);
			},
			/* states: { LED name: 'on' | 'off' | 'blink' }; an LED that is
			   missing from it is drawn unlit and says so in its tooltip */
			setLeds: function (states) {
				leds.forEach(function (l) {
					var s = states[l.name];
					l.node.setAttribute('fill', s === 'on' || s === 'blink' ? l.fill : COLORS.unlit);
					l.node.classList.toggle('dash-blink', s === 'blink');
					l.node.firstChild.textContent = l.name + ': ' + (s || 'unknown');
				});
			}
		};
	}
});
