/*
 * Small hand-written SVG line charts (no libraries). Used by the Trends page and by the printable report.
 *
 * spec: { width, height, from, to (ms), yMin, yMax, yStep, unit,
 *         zones:[{lo, hi, color}], hlines:[{v, color, dash, label}],
 *         bands:[{color, pts:[[t, lo, hi]]}],
 *         lines:[{name, color, width, dash, pts:[[t, v, lo?, hi?]]}], gapMs, legend }
 * Colours are CSS values, for example "var(--acc)" on the page or "#2563d6" in the report.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LiveCharts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var M = { l: 46, r: 12, t: 22, b: 26 };
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function n1(v) { return Math.round(v * 10) / 10; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function timeLabel(t, span) {
    var d = new Date(t), hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (span <= 36 * 3600000) return hm;
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }
  function fullTime(t) {
    var d = new Date(t);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function geometry(spec) {
    var W = spec.width || 720, H = spec.height || 220;
    var g = { W: W, H: H, from: spec.from, to: spec.to, yMin: spec.yMin, yMax: spec.yMax };
    g.x = function (t) { return M.l + (t - g.from) / Math.max(1, g.to - g.from) * (W - M.l - M.r); };
    g.y = function (v) { return M.t + (g.yMax - Math.max(g.yMin, Math.min(g.yMax, v))) / (g.yMax - g.yMin) * (H - M.t - M.b); };
    g.tAt = function (x) { return g.from + (x - M.l) / (W - M.l - M.r) * (g.to - g.from); };
    return g;
  }

  /** Split points into runs: a run ends at a missing value or a gap longer than gapMs. */
  function runs(pts, gapMs) {
    var out = [], cur = [], prev = null;
    pts.forEach(function (p) {
      if (p[1] == null || !isFinite(p[1])) { if (cur.length) out.push(cur); cur = []; prev = null; return; }
      if (prev != null && p[0] - prev > gapMs) { if (cur.length) out.push(cur); cur = []; }
      cur.push(p); prev = p[0];
    });
    if (cur.length) out.push(cur);
    return out;
  }

  function svg(spec) {
    var g = geometry(spec), W = g.W, H = g.H, span = g.to - g.from;
    var gap = spec.gapMs || 150000, s = [];
    s.push('<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="' + esc(spec.label || 'Chart') + '" xmlns="http://www.w3.org/2000/svg" style="display:block;font:10px system-ui,sans-serif">');
    (spec.zones || []).forEach(function (z) {
      s.push('<rect x="' + M.l + '" y="' + n1(g.y(z.hi)) + '" width="' + (W - M.l - M.r) + '" height="' + n1(g.y(z.lo) - g.y(z.hi)) + '" style="fill:' + z.color + ';opacity:.16"/>');
    });
    var step = spec.yStep || 10;
    for (var v = Math.ceil(g.yMin / step) * step; v <= g.yMax + 0.001; v += step) {
      var y = n1(g.y(v));
      s.push('<line x1="' + M.l + '" x2="' + (W - M.r) + '" y1="' + y + '" y2="' + y + '" style="stroke:var(--line,#ccc);stroke-width:1"/>');
      s.push('<text x="' + (M.l - 6) + '" y="' + (y + 3) + '" text-anchor="end" style="fill:var(--dim,#667)">' + v + '</text>');
    }
    if (spec.unit) s.push('<text x="4" y="11" style="fill:var(--dim,#667)">' + esc(spec.unit) + '</text>');
    var nT = W < 520 ? 4 : 6;
    for (var i = 0; i <= nT; i++) {
      var t = g.from + span * i / nT, x = n1(g.x(t));
      s.push('<text x="' + x + '" y="' + (H - 8) + '" text-anchor="' + (i === 0 ? 'start' : i === nT ? 'end' : 'middle') + '" style="fill:var(--dim,#667)">' + timeLabel(t, span) + '</text>');
    }
    (spec.hlines || []).forEach(function (h) {
      var y = n1(g.y(h.v));
      s.push('<line x1="' + M.l + '" x2="' + (W - M.r) + '" y1="' + y + '" y2="' + y + '" style="stroke:' + h.color + ';stroke-width:1;stroke-dasharray:' + (h.dash || '4 3') + '"/>');
      if (h.label) s.push('<text x="' + (W - M.r - 2) + '" y="' + (y - 3) + '" text-anchor="end" style="fill:' + h.color + '">' + esc(h.label) + '</text>');
    });
    (spec.bands || []).forEach(function (b) {
      runs(b.pts.map(function (p) { return [p[0], p[1], p[2]]; }), gap).forEach(function (r) {
        if (r.length < 2) return;
        var top = r.map(function (p) { return n1(g.x(p[0])) + ',' + n1(g.y(p[2])); });
        var bot = r.slice().reverse().map(function (p) { return n1(g.x(p[0])) + ',' + n1(g.y(p[1])); });
        s.push('<polygon points="' + top.concat(bot).join(' ') + '" style="fill:' + b.color + ';opacity:.2"/>');
      });
    });
    (spec.lines || []).forEach(function (ln) {
      runs(ln.pts, gap).forEach(function (r) {
        if (r.length === 1) { s.push('<circle cx="' + n1(g.x(r[0][0])) + '" cy="' + n1(g.y(r[0][1])) + '" r="2" style="fill:' + ln.color + '"/>'); return; }
        var d = r.map(function (p, k) { return (k ? 'L' : 'M') + n1(g.x(p[0])) + ' ' + n1(g.y(p[1])); }).join('');
        s.push('<path d="' + d + '" style="fill:none;stroke:' + ln.color + ';stroke-width:' + (ln.width || 1.6) + ';stroke-linejoin:round;stroke-linecap:round' + (ln.dash ? ';stroke-dasharray:' + ln.dash : '') + '"/>');
      });
    });
    if (spec.legend) {
      var lx = M.l;
      (spec.lines || []).forEach(function (ln) {
        s.push('<rect x="' + lx + '" y="7" width="10" height="3" style="fill:' + ln.color + '"/><text x="' + (lx + 14) + '" y="11" style="fill:var(--fg,#223)">' + esc(ln.name) + '</text>');
        lx += 24 + ln.name.length * 5.6;
      });
    }
    s.push('<line class="xh" x1="0" x2="0" y1="' + M.t + '" y2="' + (H - M.b) + '" style="stroke:var(--dim,#667);stroke-width:1;display:none"/>');
    s.push('</svg>');
    return s.join('');
  }

  /** Draw into an element and add a hover read-out. */
  function mount(el, spec) {
    el.style.position = 'relative';
    el.innerHTML = svg(spec) + '<div class="tip" style="position:absolute;display:none;pointer-events:none;background:var(--card2,#eee);border:1px solid var(--line,#ccc);border-radius:8px;padding:5px 8px;font-size:12px;white-space:nowrap;z-index:2"></div>';
    var s = el.querySelector('svg'), tip = el.querySelector('.tip'), xh = el.querySelector('.xh'), g = geometry(spec);
    function nearest(pts, t, maxd) {
      var best = null, bd = 1e18;
      for (var i = 0; i < pts.length; i++) { var d = Math.abs(pts[i][0] - t); if (d < bd) { bd = d; best = pts[i]; } }
      return best && bd <= maxd ? best : null;
    }
    function move(e) {
      var r = s.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * g.W;
      if (px < M.l || px > g.W - M.r) return leave();
      var t = g.tAt(px), rows = [], maxd = Math.max(spec.gapMs || 150000, (g.to - g.from) / 120);
      (spec.lines || []).forEach(function (ln) {
        var p = nearest(ln.pts.filter(function (q) { return q[1] != null; }), t, maxd);
        if (p) rows.push('<span style="color:' + ln.color + '">●</span> ' + esc(ln.name) + ' <b>' + n1(p[1]) + (spec.unit ? ' ' + esc(spec.unit) : '') + '</b>' + (p[2] != null && p[3] != null ? ' <span style="opacity:.7">(' + n1(p[2]) + ' to ' + n1(p[3]) + ')</span>' : ''));
      });
      if (!rows.length) return leave();
      tip.innerHTML = '<div style="opacity:.7">' + fullTime(t) + '</div>' + rows.join('<br>');
      tip.style.display = 'block';
      var left = (e.clientX - r.left) + 12; if (left + tip.offsetWidth > r.width) left = (e.clientX - r.left) - tip.offsetWidth - 12;
      tip.style.left = Math.max(0, left) + 'px'; tip.style.top = Math.max(0, (e.clientY - r.top) - 10) + 'px';
      var sx = (px / g.W * r.width); xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.style.display = '';
    }
    function leave() { tip.style.display = 'none'; xh.style.display = 'none'; }
    s.addEventListener('pointermove', move); s.addEventListener('pointerleave', leave);
  }

  /** Ready-made charts for one channel's history points. o: { from, to, step, th, colors:{acc,teal,warn,bad,ok}, width, height } */
  function channelSpecs(points, o) {
    var c = o.colors, th = o.th, gap = Math.max(150000, (o.step || 60000) * 3);
    var base = { width: o.width || 720, height: o.height || 200, from: o.from, to: o.to, gapMs: gap };
    function mk(extra) { var r = {}, k; for (k in base) r[k] = base[k]; for (k in extra) r[k] = extra[k]; return r; }
    var sig = mk({
      label: 'Signal strength', yMin: -100, yMax: -30, yStep: 10, unit: 'dBm',
      bands: [{ color: c.acc, pts: points.map(function (b) { return [b.t, b.rmin, b.rmax]; }) }],
      lines: [{ name: 'Signal (stronger antenna)', color: c.acc, pts: points.map(function (b) { return [b.t, b.ra, b.rmin, b.rmax]; }) }],
      hlines: [{ v: th.weakRf, color: c.bad, label: 'weak ' + th.weakRf }]
    });
    var aud = mk({
      label: 'Audio peaks', yMin: -60, yMax: 0, yStep: 10, unit: 'dBFS',
      zones: [{ lo: th.optLo, hi: th.optHi, color: c.teal }],
      lines: [{ name: 'Loudest peak', color: c.acc, pts: points.map(function (b) { return [b.t, b.act ? b.pk : null]; }) }],
      hlines: [{ v: -1, color: c.bad, label: 'clip' }]
    });
    var mx = 60;
    points.forEach(function (b) { if (b.bm != null && b.bm > mx) mx = b.bm; });
    var step = [30, 60, 120, 240, 300, 600, 1200].filter(function (x) { return mx / x <= 6; })[0] || 1200;
    var bat = mk({
      label: 'Battery', yMin: 0, yMax: Math.ceil(mx / step) * step, yStep: step, unit: 'min left',
      lines: [{ name: 'Battery run time', color: c.ok, pts: points.map(function (b) { return [b.t, b.bm]; }) }]
    });
    return { signal: sig, audio: aud, battery: bat, hasBattery: points.some(function (b) { return b.bm != null; }) };
  }

  return { svg: svg, mount: mount, fullTime: fullTime, timeLabel: timeLabel, channelSpecs: channelSpecs };
});
