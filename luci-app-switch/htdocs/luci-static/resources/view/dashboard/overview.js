'use strict';
'require view';
'require rpc';
'require poll';
'require dom';
'require switch.devices as devices';
'require switch.faceplate as faceplate';

/*
 * Read-only switch dashboard: live port state on a drawn faceplate, plus
 * system / time / device / resource cards.
 *
 * This view fetches data and decides what each port's state IS. How a switch
 * looks is data in switch/devices.js, drawn by switch/faceplate.js; supporting
 * another device should not need changes here.
 *
 * Data is read-only: ubus core methods (system board/info, network.device
 * status) plus a tiny read-only rpcd helper (object "dashboard") for CPU,
 * storage, VLANs and SFP modules. The ACL grants read access only.
 */

var POLL_INTERVAL = 5;      /* seconds: link/vlan/resource refresh */
var SFP_POLL_INTERVAL = 15; /* seconds: SFP temperature (changes slowly) */

/* ---- read-only RPC declarations ---- */
var callBoard   = rpc.declare({ object: 'system', method: 'board' });
var callInfo    = rpc.declare({ object: 'system', method: 'info' });
var callDevices = rpc.declare({ object: 'network.device', method: 'status', expect: { '': {} } });
var callCpu     = rpc.declare({ object: 'dashboard', method: 'cpu', expect: { '': {} } });
var callStorage = rpc.declare({ object: 'dashboard', method: 'storage', expect: { '': {} } });
var callVlans   = rpc.declare({ object: 'dashboard', method: 'vlans', expect: { '': {} } });
var callSfp     = rpc.declare({ object: 'dashboard', method: 'sfp', expect: { '': {} } });
var callLeds    = rpc.declare({ object: 'dashboard', method: 'leds', expect: { leds: {} } });

/* ---- small helpers ---- */
function human(bytes) {
	bytes = Number(bytes) || 0;
	var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
	while (bytes >= 1024 && i < u.length - 1) { bytes /= 1024; i++; }
	return (bytes < 10 && i > 0 ? bytes.toFixed(1) : Math.round(bytes)) + ' ' + u[i];
}

function splitModel(board) {
	var model = (board.model || '').trim();
	var parts = model ? model.split(/\s+/) : [];
	if (parts.length > 1)
		return { mfr: parts[0], model: parts.slice(1).join(' ') };
	var bn = board.board_name || '';
	var mfr = bn.indexOf(',') > 0 ? bn.split(',')[0] : '';
	if (mfr) mfr = mfr.charAt(0).toUpperCase() + mfr.slice(1);
	return { mfr: mfr, model: model };
}

function fmtUptime(sec) {
	sec = parseInt(sec, 10) || 0;
	var d = Math.floor(sec / 86400); sec %= 86400;
	var h = Math.floor(sec / 3600);  sec %= 3600;
	var m = Math.floor(sec / 60);    var s = sec % 60;
	return d + 'd ' + h + 'h ' + m + 'm ' + s + 's';
}

function fmtLocaltime(epoch) {
	if (!epoch) return '\u2014';
	var d = new Date(epoch * 1000);
	function p(n) { return (n < 10 ? '0' : '') + n; }
	return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
		' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}

/* a cable is "plugged + linked" when the netdev reports carrier */
function isLinkUp(st) { return !!(st && st.carrier); }

/* Speed LED, relative to what the port can do: 'full' at its top speed,
   'reduced' one tier down, null (unlit) below that or without link. 10 Mbps on
   copper has no speed-LED colour on the real hardware either. */
function speedLed(st, port) {
	if (!isLinkUp(st)) return null;
	var mbit = parseInt(st.speed, 10);
	if (mbit >= port.full)    return 'full';
	if (mbit >= port.reduced) return 'reduced';
	return null;
}
/* a port that's administratively shut down (not just unplugged) gets its
   own colour on the body so the two are distinguishable at a glance. */
function isDisabled(st) { return !!(st && st.up === false); }

function speedLabel(st) {
	if (!st)         return 'no data';
	if (!st.carrier) return 'no link';
	var mbit = parseInt(st.speed, 10);
	if (isNaN(mbit) || mbit <= 0) return 'link up';
	if (mbit >= 1000) return (mbit / 1000) + ' Gbps';
	return mbit + ' Mbps';
}

/* human port status for the hover card */
function statusText(st) {
	if (!st)              return 'No data';
	if (st.up === false)  return 'Disabled';
	return st.carrier ? 'Connected' : 'No link';
}
function statusKind(st) {
	if (st && st.carrier)     return 'up';
	if (st && st.up === false) return 'off';
	return 'down';
}
/* duplex, from an explicit field or the trailing F/H on the speed string */
function duplexLabel(st) {
	if (!st || !st.carrier) return '';
	if (st.duplex === 'full' || /F$/.test(String(st.speed))) return 'full duplex';
	if (st.duplex === 'half' || /H$/.test(String(st.speed))) return 'half duplex';
	return '';
}

/* turn `bridge -j vlan show` output into { ifname: [ {vid,end,pvid,tagged} ] } */
function buildVlanLookup(payload) {
	var list = (payload && payload.bridge) || [];
	var map = {};
	if (!Array.isArray(list)) return map;
	list.forEach(function (e) {
		if (!e || !e.ifname) return;
		map[e.ifname] = (e.vlans || []).map(function (v) {
			var flags = v.flags || [];
			return {
				vid:    v.vlan,
				end:    v.vlanEnd || v.vlan,
				pvid:   flags.indexOf('PVID') >= 0,
				tagged: flags.indexOf('Egress Untagged') < 0
			};
		});
	});
	return map;
}
/* this port's entry for one VLAN id, or undefined when it isn't a member */
function vlanEntry(list, vid) {
	return (list || []).filter(function (v) { return vid >= v.vid && vid <= v.end; })[0];
}
/* Render the VLAN list as a fixed-width block: each entry is up to a 4-digit
   id plus ONE flag letter (P = PVID, T = tagged, U = untagged), comma-space
   separated, with a hard line break every 5 entries. Five 4-digit entries +
   flags + separators come to 33 chars, so the value field is sized to 34
   chars (see .dash-tip-v-vlans) and the card width never changes with
   the number of VLANs. Ranges (e.g. 100-110) are wider than 4 digits and the
   rare line carrying one will soft-wrap inside the same fixed field. */
var VLANS_PER_LINE = 5;
function formatVlans(list) {
	if (!list || !list.length) return null;
	var toks = list.map(function (v) {
		var id = (v.end && v.end !== v.vid) ? (v.vid + '\u2013' + v.end) : String(v.vid);
		var f = v.pvid ? 'P' : (v.tagged ? 'T' : 'U');
		return id + f;
	});
	var lines = [];
	for (var i = 0; i < toks.length; i += VLANS_PER_LINE)
		lines.push(toks.slice(i, i + VLANS_PER_LINE).join(', '));
	return lines.join('\n');
}

/* compute a CPU% from two /proc/stat samples */
function cpuPercent(prev, cur) {
	if (!prev || !cur) return null;
	var dt = cur.total - prev.total;
	var di = cur.idle - prev.idle;
	if (dt <= 0) return null;
	return Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100)));
}

/* 2500 -> "2.5G", 100 -> "100M" */
function shortSpeed(mbit) {
	return mbit >= 1000 ? (mbit / 1000) + 'G' : mbit + 'M';
}

return view.extend({
	load: function () {
		return Promise.all([
			callBoard().catch(function () { return {}; }),
			callInfo().catch(function () { return {}; }),
			callDevices().catch(function () { return {}; }),
			callCpu().catch(function () { return null; }),
			callStorage().catch(function () { return {}; }),
			callVlans().catch(function () { return {}; }),
			callSfp().catch(function () { return {}; }),
			callLeds().catch(function () { return {}; })
		]);
	},

	cpuPrev: null,
	vlan: null,   /* VLAN shown on the faceplate, null = port status */

	/* ---------- faceplate ---------- */
	renderFaceplate: function (board, devs) {
		/* One reusable hover card. It is mounted at the view root (see render),
		   NOT next to the drawing: the faceplate card scrolls (overflow), and a
		   tall card placed inside it would trigger a scrollbar. As a fixed-
		   position element at the root it floats over everything below instead. */
		this.tip = E('div', { 'class': 'dash-tip', 'aria-hidden': 'true' });
		this.face = null;
		this.vlanBar = '';   /* goes into the card's title row, see render */

		var device = devices.lookup(board.board_name, Object.keys(devs));
		if (!device)
			return E('div', { 'class': 'dash-muted' }, 'no switch ports found');

		this.face = faceplate.create(device, this.showTip.bind(this), this.hideTip.bind(this));
		this.legendEl = E('div', { 'class': 'dash-legend' });
		this.vlanBar = this.renderVlanBar();
		this.updateFaceplate(devs);
		this.updateLegend();
		this.face.setLeds(this.lastLeds);
		return E('div', {}, [
			E('div', { 'class': 'dash-faceplate-wrap' }, [ this.face.node ]),
			this.legendEl,
			device.generic ? E('div', { 'class': 'dash-muted' }, [
				'Generic layout: no drawing for board "' + (board.board_name || 'unknown') +
				'" yet. Add one in switch/devices.js.'
			]) : ''
		]);
	},

	/* ---------- VLAN view: pick a VLAN, see its member ports ---------- */
	renderVlanBar: function () {
		var self = this;
		this.vlanKey = null;   /* forces the choices to be filled in */
		this.vlanSelect = E('select', { 'id': 'dash-vlan', 'aria-label': 'Show on faceplate' });
		this.vlanSelect.addEventListener('change', function () {
			self.vlan = this.value ? Number(this.value) : null;
			self.updateFaceplate(self.lastDevs);
			self.updateLegend();
		});
		this.vlanSum = E('span', { 'class': 'dash-vlan-sum' });
		return E('div', { 'class': 'dash-vlan-bar' }, [
			this.vlanSum, this.vlanSelect
		]);
	},

	/* Bring the choices in line with the VLANs that exist on the drawn ports.
	   Touches the <select> only when they changed, so that a poll doesn't
	   close it while it is open. */
	updateVlanChoices: function () {
		var vids = {}, vlans = this.lastVlans || {};
		Object.keys(this.face.ports).forEach(function (dev) {
			(vlans[dev] || []).forEach(function (v) {
				for (var id = v.vid; id <= v.end; id++) vids[id] = true;
			});
		});
		var list = Object.keys(vids).map(Number).sort(function (a, b) { return a - b; });
		var key = list.join();
		if (key === this.vlanKey) return;
		this.vlanKey = key;

		if (this.vlan !== null && !vids[this.vlan]) {
			this.vlan = null;   /* the VLAN on display was removed */
			this.updateLegend();
		}
		dom.content(this.vlanSelect, [ E('option', { 'value': '' }, 'Port status') ]
			.concat(list.map(function (id) { return E('option', { 'value': id }, 'VLAN ' + id); })));
		this.vlanSelect.value = this.vlan === null ? '' : String(this.vlan);
		this.vlanBar.style.display = list.length ? '' : 'none';
	},

	/* ---------- hover card ---------- */
	buildTipContent: function (dev) {
		var port = this.face.ports[dev];
		var st  = (this.lastDevs  || {})[dev];
		var vls = formatVlans((this.lastVlans || {})[dev]);
		var dup = duplexLabel(st);
		var speed = (st && st.carrier)
			? (speedLabel(st) + (dup ? ' \u00b7 ' + dup : ''))
			: '\u2014';
		function row(k, v, extra) {
			return E('div', { 'class': 'dash-tip-row' }, [
				E('span', { 'class': 'dash-tip-k' }, k),
				E('span', { 'class': 'dash-tip-v' + (extra || '') }, [ v ])
			]);
		}
		var statusV = E('span', { 'class': 'dash-tip-status' }, [
			E('span', { 'class': 'dash-tip-led kind-' + statusKind(st) }),
			statusText(st)
		]);
		var out = [
			E('div', { 'class': 'dash-tip-title' }, dev),
			row('Status', statusV),
			row('Speed',  speed)
		];
		/* Ports with a module: show the transceiver type and (when the module has DDM)
		   its temperature. Passive DACs report a type but no sensor. */
		var ty = (this.lastSfpType || {})[dev];
		if (port.type.module || ty) {
			out.push(row('Type', ty || '\u2014', ty ? '' : ' is-muted'));
			var t = (this.lastSfp || {})[dev];
			var has = (typeof t === 'number' && isFinite(t));
			out.push(row('Temp', has ? (t.toFixed(1) + '\u202f\u00b0C') : '\u2014',
				has ? '' : ' is-muted'));
		}
		/* VLANs: same left-key / right-value row as the others. The value is a
		   fixed-width field listing ids comma-separated, 5 per line
		   (see formatVlans + .dash-tip-v-vlans). */
		out.push(E('div', { 'class': 'dash-tip-row dash-tip-row-vlans' }, [
			E('span', { 'class': 'dash-tip-k' }, 'VLANs'),
			E('span', { 'class': 'dash-tip-v dash-tip-v-vlans' + (vls ? '' : ' is-muted') }, vls || 'none')
		]));
		return out;
	},

	showTip: function (dev) {
		var tip = this.tip;
		this.activeTip = dev;
		dom.content(tip, this.buildTipContent(dev));
		tip.classList.add('is-on');

		/* The card is position:fixed (viewport-relative) on purpose: the
		   faceplate panel has overflow-x:auto, which would otherwise clip the
		   card and add a scrollbar. Fixed positioning escapes that container,
		   so the card just overlays whatever is below for as long as the cursor
		   is on the port, and never makes the faceplate scroll. It always drops
		   straight down from the port. */
		var pr = this.face.ports[dev].hit.getBoundingClientRect();
		var vw = window.innerWidth, m = 8;
		var tw = tip.offsetWidth;
		var cx = pr.left + pr.width / 2;
		cx = Math.max(tw / 2 + m, Math.min(vw - tw / 2 - m, cx)); /* keep on screen horizontally */
		tip.style.left = cx + 'px';
		tip.style.top  = (pr.bottom + m) + 'px';
	},

	hideTip: function (dev) {
		if (dev && this.activeTip !== dev) return;
		this.activeTip = null;
		this.tip.classList.remove('is-on');
	},

	updateFaceplate: function (devs) {
		this.lastDevs = devs = devs || {};
		if (!this.face) return;
		this.updateVlanChoices();

		var vid = this.vlan, untagged = 0, tagged = 0;
		for (var dev in this.face.ports) {
			var st = devs[dev], up = isLinkUp(st);
			var status, mark = '', label = dev + ': ' + statusText(st) + (up ? ', ' + speedLabel(st) : '');

			if (vid !== null) {
				var entry = vlanEntry((this.lastVlans || {})[dev], vid);
				status = !entry ? 'other' : entry.tagged ? 'tagged' : 'untagged';
				if (status === 'tagged')   { mark = 'T'; tagged++; }
				if (status === 'untagged') { mark = 'U'; untagged++; }
				label += ', ' + (entry ? status + ' in' : 'not in') + ' VLAN ' + vid;
			}
			else {
				/* a module that reports a type is in the cage even without link */
				var idle = !!(this.lastSfpType || {})[dev];
				status = up ? 'up' : isDisabled(st) ? 'off' : idle ? 'idle' : 'down';
			}
			this.face.setPort(dev, {
				status: status,
				mark:   mark,
				link:   up,
				speed:  speedLed(st, this.face.ports[dev]),
				label:  label
			});
		}
		this.vlanSum.textContent = vid === null ? '' : untagged + ' untagged, ' + tagged + ' tagged';
		/* keep an open hover card in sync with fresh data */
		if (this.activeTip) this.showTip(this.activeTip);
	},

	updateLegend: function () {
		/* spell out what green/amber mean for the port types on this device,
		   e.g. "1G copper / 10G SFP" */
		var ports = this.face.ports;
		function speeds(key) {
			var seen = [];
			Object.keys(ports).forEach(function (dev) {
				var t = shortSpeed(ports[dev][key]) + ' ' + ports[dev].type.name;
				if (seen.indexOf(t) < 0) seen.push(t);
			});
			return seen.join(' / ');
		}
		var c = faceplate.colors, vlan = this.vlan !== null;
		var items = [
			[ c.up,      'Link' ],
			[ c.down,    'No link' ],
			[ c.off,     'Disabled' ],
			[ c.full,    'LED \u00b7 full speed (' + speeds('full') + ') \u00b7 also Link/Act' ],
			[ c.reduced, 'LED \u00b7 reduced speed (' + speeds('reduced') + ')' ]
		];
		if (vlan)
			items = [
				[ c.untagged, 'U \u00b7 untagged' ],
				[ c.tagged,   'T \u00b7 tagged' ],
				[ c.other,    'Not a member' ]
			];
		else if (Object.keys(ports).some(function (dev) { return ports[dev].type.module; }))
			items.splice(2, 0, [ c.idle, 'Module, no link' ]);
		var els = items.map(function (it) {
			return E('span', { 'class': 'dash-legend-item' }, [
				E('span', { 'class': 'dash-legend-dot', 'style': 'background:' + it[0] }),
				it[1]
			]);
		});
		els.push(E('span', { 'class': 'dash-legend-key' },
			vlan ? 'LEDs keep showing link and speed'
			     : 'VLAN flags: P primary \u00b7 T tagged \u00b7 U untagged'));
		dom.content(this.legendEl, els);
	},

	/* ---------- generic card / kv / bar builders ---------- */
	card: function (title, body) {
		return E('div', { 'class': 'dash-card' }, [
			E('h3', { 'class': 'dash-card-title' }, title),
			E('div', { 'class': 'dash-card-body' }, body)
		]);
	},
	kv: function (rows) {
		return E('div', { 'class': 'dash-kv' }, rows.map(function (r) {
			return E('div', { 'class': 'dash-kv-row' }, [
				E('span', { 'class': 'dash-kv-k' }, r[0]),
				E('span', { 'class': 'dash-kv-v' }, [ (r[1] != null && r[1] !== '') ? r[1] : '\u2014' ])
			]);
		}));
	},
	bar: function (label, pct, valueText) {
		pct = Math.max(0, Math.min(100, pct || 0));
		var fill = E('div', { 'class': 'dash-bar-fill', 'style': 'width:' + pct + '%' });
		var val  = E('span', { 'class': 'dash-bar-val' }, valueText);
		var row = E('div', { 'class': 'dash-bar-row' }, [
			E('div', { 'class': 'dash-bar-head' }, [ E('span', {}, label), val ]),
			E('div', { 'class': 'dash-bar-track' }, [ fill ])
		]);
		row._fill = fill; row._val = val;
		return row;
	},
	setBar: function (row, pct, valueText) {
		if (!row) return;
		row._fill.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
		row._val.textContent = valueText;
	},

	/* ---------- resource derivations ---------- */
	memParts: function (info) {
		var m = info.memory || {};
		var total = m.total || 0;
		var avail = (m.available != null) ? m.available : (m.free || 0);
		var used  = Math.max(0, total - avail);
		var pct   = total ? Math.round(used / total * 100) : 0;
		return { total: total, avail: avail, used: used, pct: pct };
	},
	memText: function (mp) { return human(mp.used) + ' / ' + human(mp.total); },

	storageRows: function (st) {
		var self = this, mounts = (st && st.mounts) || [];
		if (!mounts.length) return [ E('div', { 'class': 'dash-muted' }, 'no storage data') ];
		return mounts.map(function (m) {
			var total = (m.total || 0) * 1024, used = (m.used || 0) * 1024;
			var pct = total ? Math.round(used / total * 100) : 0;
			return self.bar('Storage ' + m.mount, pct, human(used) + ' / ' + human(total));
		});
	},

	render: function (data) {
		var self  = this;
		var board = data[0] || {}, info = data[1] || {}, devs = data[2] || {};
		this.cpuPrev = data[3] || null;
		var storage = data[4] || {};
		this.lastVlans = buildVlanLookup(data[5] || {});
		this.lastSfp = (data[6] && data[6].temps) || {};
		this.lastSfpType = (data[6] && data[6].types) || {};
		this.lastLeds = data[7] || {};

		var nm = splitModel(board);
		var sysCard = self.card('System', self.kv([
			[ 'Hostname', board.hostname ],
			[ 'Manufacturer', nm.mfr ],
			[ 'Model', nm.model ]
		]));

		var timeV = E('span', {}, fmtLocaltime(info.localtime));
		var upV   = E('span', {}, fmtUptime(info.uptime));
		var timeCard = self.card('Time', self.kv([
			[ 'Current', timeV ],
			[ 'Uptime', upV ]
		]));

		var rel = board.release || {};
		var devCard = self.card('Device', self.kv([
			[ 'Firmware', rel.description || rel.version ],
			[ 'Target', rel.target ],
			[ 'Kernel', board.kernel ],
			[ 'Arch', board.system ]
		]));

		var mp = self.memParts(info);
		self.cpuBar = self.bar('CPU', 0, 'measuring\u2026');
		self.memBar = self.bar('Memory', mp.pct, self.memText(mp));
		var availRow = E('div', { 'class': 'dash-kv-row' }, [
			E('span', { 'class': 'dash-kv-k' }, 'Available memory'),
			(self.availV = E('span', { 'class': 'dash-kv-v' }, human(mp.avail)))
		]);
		self.storageWrap = E('div', {}, self.storageRows(storage));
		var resCard = self.card('Resources', E('div', { 'class': 'dash-bars' }, [
			self.cpuBar, self.memBar, availRow, self.storageWrap
		]));

		var face = self.renderFaceplate(board, devs);
		var faceCard = E('div', { 'class': 'dash-card dash-card-wide' }, [
			E('div', { 'class': 'dash-face-head' }, [
				E('h3', { 'class': 'dash-card-title' }, [ board.model || 'Switch' ]),
				self.vlanBar
			]),
			face
		]);

		var root = E('div', { 'class': 'dash' }, [
			E('style', {}, self.css()),
			faceCard,
			E('div', { 'class': 'dash-grid' }, [ sysCard, timeCard, devCard, resCard ])
		]);
		/* mount the hover card at the root (it's position:fixed) so it overlays
		   the page and never lives inside the faceplate's scroll container */
		root.appendChild(self.tip);

		poll.add(function () {
			return Promise.all([
				callDevices().catch(function () { return {}; }),
				callInfo().catch(function () { return {}; }),
				callCpu().catch(function () { return null; }),
				callStorage().catch(function () { return {}; }),
				callVlans().catch(function () { return {}; }),
				callLeds().catch(function () { return {}; })
			]).then(function (res) {
				self.lastVlans = buildVlanLookup(res[4]);
				self.updateFaceplate(res[0]);
				if (self.face) self.face.setLeds(res[5] || {});
				var i = res[1] || {};
				timeV.textContent = fmtLocaltime(i.localtime);
				upV.textContent = fmtUptime(i.uptime);
				var mp2 = self.memParts(i);
				self.setBar(self.memBar, mp2.pct, self.memText(mp2));
				self.availV.textContent = human(mp2.avail);

				var cur = res[2];
				var pct = cpuPercent(self.cpuPrev, cur);
				if (cur) self.cpuPrev = cur;
				if (pct != null) self.setBar(self.cpuBar, pct, pct + '%');

				dom.content(self.storageWrap, self.storageRows(res[3]));
			});
		}, POLL_INTERVAL);

		/* SFP module temperature changes slowly and costs an I2C read, so poll
		   it on a longer cycle; redraw so a module that was plugged or pulled shows up. */
		poll.add(function () {
			return callSfp().then(function (r) {
				self.lastSfp = (r && r.temps) || {};
				self.lastSfpType = (r && r.types) || {};
				self.updateFaceplate(self.lastDevs);
			}).catch(function () {});
		}, SFP_POLL_INTERVAL);

		return root;
	},

	handleSaveApply: null, handleSave: null, handleReset: null,

	css: function () {
		return [
			'.dash{--c-card:#ffffff;--c-border:#e2e6ec;--c-title:#1b6fb3;',
			'--c-muted:#6b7280;--c-text:#1f2937;',
			'--c-tip:#1f2937;--c-tip-text:#f3f5f8;--c-tip-border:#000;',
			'--c-tip-title:#7fc1f0;--c-tip-muted:#aab3c0;}',
			'@media (prefers-color-scheme:dark){.dash{--c-card:#22272e;--c-border:#333b45;',
			'--c-title:#5ab1e8;--c-muted:#9aa4b2;--c-text:#e6e9ee;',
			'--c-tip:#0f1216;--c-tip-text:#e6e9ee;--c-tip-border:#3a434f;',
			'--c-tip-title:#7fc1f0;--c-tip-muted:#9aa4b2;}}',
			'.dash{color:var(--c-text);}',
			'.dash-card{background:var(--c-card);border:1px solid var(--c-border);border-radius:10px;padding:14px 16px;margin:0 0 14px;}',
			'.dash-card-wide{overflow-x:auto;}',
			'.dash-card-title{margin:0 0 10px;font-size:14px;font-weight:600;color:var(--c-title);letter-spacing:.02em;}',
			'.dash-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;}',
			'.dash-grid .dash-card{margin:0;}',
			'.dash-kv-row{display:flex;justify-content:space-between;gap:12px;padding:4px 0;font-size:13px;border-bottom:1px solid var(--c-border);}',
			'.dash-kv-row:last-child{border-bottom:0;}',
			'.dash-kv-k{color:var(--c-muted);}.dash-kv-v{text-align:right;font-variant-numeric:tabular-nums;}',
			'.dash-muted{color:var(--c-muted);font-size:13px;padding:4px 0;}',
			'.dash-faceplate-wrap{min-width:960px;position:relative;}',
			'.dash-faceplate-svg{width:100%;height:auto;display:block;}',
			'.dash-port{cursor:default;outline:none;}',
			'.dash-port-hit{pointer-events:all;}',
			'.dash-blink{animation:dash-blink 1s steps(1) infinite;}@keyframes dash-blink{50%{opacity:.2;}}',
			'.dash-port:hover .dash-port-hit,.dash-port:focus .dash-port-hit{stroke:#5ab1e8;stroke-width:4;}',
			'.dash-print{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-weight:400;',
			'pointer-events:none;user-select:none;}',
			'.dash-mark{font-weight:700;fill:#0b0c0d;}',
			/* same minimum width as the drawing, so both scroll together */
			'.dash-face-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:960px;margin:0 0 10px;}',
			'.dash-face-head .dash-card-title{margin:0;}',
			'.dash-vlan-bar{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--c-muted);}',
			'.dash-vlan-bar select{width:auto;min-width:130px;margin:0;}',
			/* hover card: fixed width so it never resizes between ports */
			'.dash-tip{position:fixed;z-index:1000;left:0;top:0;width:300px;box-sizing:border-box;',
			'padding:9px 11px;border-radius:9px;background:var(--c-tip);color:var(--c-tip-text);',
			'border:1px solid var(--c-tip-border);box-shadow:0 6px 22px rgba(0,0,0,.28);',
			'font-size:12px;line-height:1.45;pointer-events:none;opacity:0;visibility:hidden;',
			'transform:translate(-50%,0);transition:opacity .12s ease;}',
			'.dash-tip.is-on{opacity:1;visibility:visible;}',
			'.dash-tip-title{font-weight:600;margin-bottom:6px;color:var(--c-tip-title);font-size:12px;}',
			'.dash-tip-row{display:flex;justify-content:space-between;gap:14px;padding:1px 0;}',
			'.dash-tip-k{color:var(--c-tip-muted);}',
			'.dash-tip-v{text-align:right;font-variant-numeric:tabular-nums;}',
			'.dash-tip-v.is-muted{color:var(--c-tip-muted);}',
			/* VLANs are a normal row, but the value is a fixed 34-char
			   field: ids comma-separated, 5 per line, right-aligned like the rest.
			   align-items:flex-start keeps the key level with the first line. */
			'.dash-tip-row-vlans{align-items:flex-start;}',
			'.dash-tip-v-vlans{width:34ch;white-space:pre-wrap;text-align:right;',
			'line-height:1.4;}',
			'.dash-tip-status{display:inline-flex;align-items:center;gap:6px;}',
			'.dash-tip-led{width:8px;height:8px;border-radius:50%;display:inline-block;background:#c9ced6;}',
			'.dash-tip-led.kind-up{background:#40c057;}',
			'.dash-tip-led.kind-down{background:#c9ced6;}',
			'.dash-tip-led.kind-off{background:#fa5252;}',
			'.dash-legend{display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin-top:10px;font-size:12px;color:var(--c-muted);}',
			'.dash-legend-key{margin-left:auto;opacity:.9;}',
			'.dash-legend-item{display:inline-flex;align-items:center;gap:6px;}',
			'.dash-legend-dot{width:12px;height:12px;border-radius:1px;display:inline-block;border:1px solid rgba(0,0,0,.18);}',
			'.dash-bar-row{margin:0 0 12px;}.dash-bars>.dash-bar-row:last-child{margin-bottom:0;}',
			'.dash-bar-head{display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px;}',
			'.dash-bar-val{color:var(--c-muted);font-variant-numeric:tabular-nums;}',
			'.dash-bar-track{height:8px;border-radius:5px;background:#c9ced6;overflow:hidden;}',
			'.dash-bar-fill{height:100%;background:var(--c-title);border-radius:5px;transition:width .4s;}'
		].join('');
	}
});
