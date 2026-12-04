/*
 * Health checks and recommended settings, plus the helpers that shrink and summarise history.
 * Shared by the bridge (real data) and the web page (built-in preview), so both give the same advice.
 *
 * Where the numbers come from:
 *  - Shure gives no dB target for gain: it says to keep the audio indicator in its optimal range and to lower
 *    the gain if the audio distorts. The range used here (-20 to -6 dBFS, aiming for -12) is LiveMic's own
 *    default and can be changed in Settings.
 *  - Shure gives no dBm limits for signal strength. The weak-RF level and the antenna imbalance limit are
 *    LiveMic defaults and can be changed in Settings.
 *  - Shure's RF guidance is to keep a frequency about 250 kHz or more away from intermodulation products.
 *  - SLX-D transmitters have no gain command: the receiver gain is the one LiveMic can change.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LiveAdvisor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GMIN = -18, GMAX = 42;
  var CLIP_DBFS = -1;
  var ACTIVE_DBFS = -50;                     // a peak above this counts as "someone is talking or playing"

  var DEFAULTS = {
    optLo: -20, optHi: -6, aim: -12,         // peak range for the gain check (dBFS)
    weakRf: -85,                             // dBm, stronger antenna
    battMins: 30,                            // minutes of battery left
    imbalance: 12,                           // dB between antenna A and B, sustained
    spread: 15,                              // dB between channels' signal levels
    minSep: 0.25,                            // MHz, spacing / distance from intermodulation products
    output: 'any',                           // expected output level: any, MIC or LINE
    retentionDays: 14                        // how long history is kept
  };
  var LIMITS = {
    optLo: [-60, -4], optHi: [-57, -1], aim: [-60, -1], weakRf: [-110, -40], battMins: [5, 120],
    imbalance: [3, 30], spread: [5, 40], minSep: [0.05, 2], retentionDays: [1, 60]
  };
  var NAMES = {
    optLo: 'Optimal range low', optHi: 'Optimal range high', aim: 'Aim for', weakRf: 'Weak RF', battMins: 'Low battery',
    imbalance: 'Antenna imbalance', spread: 'Signal spread', minSep: 'Frequency spacing', retentionDays: 'History kept'
  };

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function r1(v) { return Math.round(v * 10) / 10; }

  /** Fill in defaults and check the values. Returns { th } or { error }. */
  function clean(input) {
    var th = {}, k;
    input = input || {};
    for (k in DEFAULTS) th[k] = DEFAULTS[k];
    for (k in LIMITS) {
      if (input[k] === undefined || input[k] === null) continue;
      var v = Number(input[k]), lim = LIMITS[k];
      var whole = k !== 'minSep';
      if (!isFinite(v) || (whole && Math.round(v) !== v) || v < lim[0] || v > lim[1])
        return { error: NAMES[k] + ' needs to be ' + (whole ? 'a whole number ' : 'a number ') + 'from ' + lim[0] + ' to ' + lim[1] };
      th[k] = v;
    }
    if (input.output !== undefined && input.output !== null) {
      var o = String(input.output).toUpperCase();
      if (o !== 'ANY' && o !== 'MIC' && o !== 'LINE') return { error: 'Expected output must be Any, Mic or Line' };
      th.output = o === 'ANY' ? 'any' : o;
    }
    if (th.optHi - th.optLo < 3) return { error: 'The optimal range needs to be at least 3 dB wide' };
    if (th.aim < th.optLo || th.aim > th.optHi) return { error: 'Aim for a level inside the optimal range' };
    return { th: th };
  }

  // ---------- history buckets ----------
  // One bucket per minute while a transmitter is linked:
  //  t start (ms), m minutes covered, n linked seconds, act seconds with audio, pk loudest peak (dBFS), rms average level,
  //  ra / rmin / rmax stronger-antenna signal average, lowest, highest (dBm), a / b antenna averages,
  //  g gain (dB), bm battery minutes left, bb battery bars, clip seconds at clipping

  function mergeBuckets(list) {
    if (list.length === 1) return list[0];
    var o = { t: list[0].t, m: 0, n: 0, act: 0, pk: -120, rms: 0, ra: 0, rmin: 1e9, rmax: -200, a: 0, b: 0, g: null, bm: null, bb: null, clip: 0 };
    list.forEach(function (b) {
      o.m += b.m || 1; o.n += b.n; o.act += b.act || 0;
      if (b.pk > o.pk) o.pk = b.pk;
      o.rms += b.rms * b.n; o.ra += b.ra * b.n; o.a += b.a * b.n; o.b += b.b * b.n;
      if (b.rmin < o.rmin) o.rmin = b.rmin;
      if (b.rmax > o.rmax) o.rmax = b.rmax;
      o.clip += b.clip || 0; o.g = b.g;
      if (b.bm != null) { o.bm = b.bm; o.bb = b.bb; }
    });
    if (o.n) { o.rms = r1(o.rms / o.n); o.ra = r1(o.ra / o.n); o.a = r1(o.a / o.n); o.b = r1(o.b / o.n); }
    return o;
  }

  /** Group buckets (sorted by time) into at most maxPoints slots. Returns { step, points }. */
  function downsample(buckets, maxPoints, from, to) {
    var span = Math.max(60000, (to || 0) - (from || 0));
    var stepMin = Math.max(1, Math.ceil(span / 60000 / Math.max(1, maxPoints)));
    var step = stepMin * 60000, out = [], cur = null, slot = null;
    buckets.forEach(function (b) {
      var s = Math.floor(b.t / step);
      if (s !== slot) { if (cur) out.push(mergeBuckets(cur)); cur = []; slot = s; }
      cur.push(b);
    });
    if (cur && cur.length) out.push(mergeBuckets(cur));
    if (stepMin > 1) out.forEach(function (b) { b.t = Math.floor(b.t / step) * step; });
    return { step: step, points: out };
  }

  /** Numbers for a stretch of minute buckets. */
  function summarize(buckets) {
    var s = { buckets: buckets.length, linkedSec: 0, actSec: 0, pkMax: null, pkRef: null, rssiAvg: null, rssiMin: null, aAvg: null, bAvg: null, clipSec: 0, gain: null, battStart: null, battEnd: null };
    if (!buckets.length) return s;
    var ra = 0, a = 0, b = 0, peaks = [];
    buckets.forEach(function (x) {
      s.linkedSec += x.n; s.actSec += x.act || 0; s.clipSec += x.clip || 0;
      ra += x.ra * x.n; a += x.a * x.n; b += x.b * x.n;
      if (s.pkMax == null || x.pk > s.pkMax) s.pkMax = x.pk;
      if (s.rssiMin == null || x.rmin < s.rssiMin) s.rssiMin = x.rmin;
      if ((x.act || 0) >= 2) peaks.push(x.pk);
      s.gain = x.g;
      if (x.bm != null) { if (s.battStart == null) s.battStart = x.bm; s.battEnd = x.bm; }
    });
    if (s.linkedSec) { s.rssiAvg = r1(ra / s.linkedSec); s.aAvg = r1(a / s.linkedSec); s.bAvg = r1(b / s.linkedSec); }
    if (peaks.length) {                                  // typical loud peak: the 90th percentile of the minutes with audio
      peaks.sort(function (p, q) { return p - q; });
      s.pkRef = peaks.length < 3 ? peaks[peaks.length - 1] : peaks[Math.min(peaks.length - 1, Math.ceil(peaks.length * 0.9) - 1)];
    }
    return s;
  }

  // ---------- the checks ----------
  var RANK = { bad: 3, warn: 2, info: 1, ok: 0 };
  function item(level, id, title, detail, fix) { var o = { level: level, id: id, title: title, detail: detail }; if (fix) o.fix = fix; return o; }
  function fmtDb(g) { return (g > 0 ? '+' : '') + g + ' dB'; }
  function fmtMin(m) { var h = Math.floor(m / 60), r = Math.round(m % 60); return h ? h + ' h ' + r + ' min' : r + ' min'; }
  function gainFix(gain, delta) {
    var to = clamp(Math.round(gain + delta), GMIN, GMAX), d = to - gain;
    return d ? { type: 'gain', delta: d, to: to } : null;
  }

  /** Frequencies in use that are too close, or that sit on an intermodulation product of two or three others. */
  function spacingIssues(list, sep) {
    var issues = [], seen = {}, i, j, k, l;
    function add(score, level, text) { var id = level + text; if (!seen[id]) { seen[id] = 1; issues.push({ score: score, level: level, text: text }); } }
    function f3(x) { return x.toFixed(3); }
    for (i = 0; i < list.length; i++) for (j = i + 1; j < list.length; j++) {
      var d = Math.abs(list[i].f - list[j].f);
      if (d < 0.0005) add(0, 'bad', list[i].name + ' and ' + list[j].name + ' are on the same frequency (' + f3(list[i].f) + ' MHz)');
      else if (d < sep) add(d, 'warn', list[i].name + ' and ' + list[j].name + ' are only ' + Math.round(d * 1000) + ' kHz apart');
    }
    for (i = 0; i < list.length; i++) for (j = 0; j < list.length; j++) {          // two transmitters: 2A - B
      if (i === j) continue;
      var p = 2 * list[i].f - list[j].f;
      for (k = 0; k < list.length; k++) {
        if (k === i || k === j) continue;
        var dd = Math.abs(p - list[k].f);
        if (dd < sep) add(dd, 'warn', 'Intermod of ' + list[i].name + ' and ' + list[j].name + ' (2×' + list[i].name + ' − ' + list[j].name + ' = ' + f3(p) + ' MHz) lands ' + Math.round(dd * 1000) + ' kHz from ' + list[k].name);
      }
    }
    if (list.length <= 24) {
      for (i = 0; i < list.length; i++) for (j = i + 1; j < list.length; j++) for (k = j + 1; k < list.length; k++) {   // three transmitters: A + B - C
        var tri = [i, j, k];
        for (var t = 0; t < 3; t++) {
          var c = tri[t], a2 = tri[(t + 1) % 3], b2 = tri[(t + 2) % 3];
          var q = list[a2].f + list[b2].f - list[c].f;
          for (l = 0; l < list.length; l++) {
            if (l === i || l === j || l === k) continue;
            var d3 = Math.abs(q - list[l].f);
            if (d3 < sep) add(d3, 'warn', 'Intermod of ' + list[a2].name + ', ' + list[b2].name + ' and ' + list[c].name + ' (' + f3(q) + ' MHz) lands ' + Math.round(d3 * 1000) + ' kHz from ' + list[l].name);
          }
        }
      }
    }
    issues.sort(function (x, y) { return x.score - y.score; });
    return issues;
  }


  /**
   * Suggest clear frequencies. opts: { lo, hi (MHz), blocked:[{lo,hi}], used:[{name,f}], sep, raster (MHz), count }
   * A suggestion is on the raster, outside every blocked range, at least `sep` from every frequency in use,
   * and no two- or three-transmitter intermodulation product lands within `sep` of it or of anything in use.
   */
  function recommend(opts) {
    var lo = opts.lo, hi = opts.hi, raster = opts.raster || 0.025, sep = opts.sep || 0.25;
    var blocked = opts.blocked || [], used = (opts.used || []).slice(), want = Math.max(1, Math.min(8, opts.count || 3));
    var picks = [], tries = 0;
    var start = Math.ceil(lo / raster - 1e-9), end = Math.floor(hi / raster + 1e-9);
    function isBlocked(f) { for (var i = 0; i < blocked.length; i++) if (f >= blocked[i].lo - 1e-9 && f <= blocked[i].hi + 1e-9) return true; return false; }
    for (var round = 0; round < want; round++) {
      var best = null, cands = [];
      for (var n = start; n <= end; n++) {
        var f = Math.round(n * raster * 1000) / 1000;
        if (isBlocked(f)) continue;
        var near = 99;
        for (var u = 0; u < used.length; u++) near = Math.min(near, Math.abs(used[u].f - f));
        if (near < sep) continue;
        var edge = Math.min(f - lo, hi - f);               // keep away from the ends of the band and from blocked ranges when there is room
        blocked.forEach(function (bk) { edge = Math.min(edge, f < bk.lo ? bk.lo - f : f - bk.hi); });
        cands.push({ f: f, score: Math.min(near, 3) + Math.min(edge, 3) / 100, near: used.length ? near : null });
      }
      cands.sort(function (x, y) { return y.score - x.score || x.f - y.f; });     // roomiest first, then the first one that passes the intermod check
      for (var ci = 0; ci < cands.length && !best; ci++) {
        tries++;
        if (used.length >= 1) {
          var iss = spacingIssues(used.concat([{ name: '\u2605', f: cands[ci].f }]), sep).filter(function (i) { return i.text.indexOf('\u2605') >= 0; });
          if (iss.length) continue;
        }
        best = cands[ci];
      }
      if (!best) break;
      picks.push(best);
      used.push({ name: 'New ' + (round + 1), f: best.f });
    }
    return { picks: picks, checked: tries };
  }

  /**
   * input: { th, windowLabel, presets, receivers:[{id,name,online,lock}],
   *          channels:[{key,rxName,online,ch,name,freq,gain,out,tx,txModel,battBars,battMins,rssiA,rssiB,stats}] }
   * returns { th, channels:{ key:{ level, items } }, system:[items] }
   */
  function analyze(input) {
    var th = (clean(input.th).th) || clean({}).th;
    var win = input.windowLabel || 'the last 15 minutes';
    var out = { th: th, channels: {}, system: [] };
    var presets = input.presets || [];
    var linkedList = [], rssiList = [];

    (input.channels || []).forEach(function (c) {
      var items = [], st = c.stats || {}, res = { key: c.key, level: 'idle', items: items };
      out.channels[c.key] = res;
      if (!c.online) {
        items.push(item('bad', 'offline', 'Receiver offline', 'LiveMic cannot reach ' + c.rxName + '. Check its power and network cable, and that Controller Access is set to Allow.'));
        res.level = 'bad'; return;
      }
      var hasSignal = st.linkedSec > 0;
      if (c.tx && c.freq) linkedList.push({ name: c.name || ('Ch ' + c.ch), f: c.freq });

      // gain
      if (hasSignal && st.actSec >= 5 && st.pkRef != null) {
        var mx = st.pkMax, ref = st.pkRef;
        if (st.clipSec > 0) {
          items.push(item('bad', 'gain', 'Clipping', 'Peaks reached clipping for ' + st.clipSec + ' s in ' + win + ' (loudest ' + mx + ' dBFS). Lower the gain so the loudest peaks stay inside ' + th.optLo + ' to ' + th.optHi + ' dBFS.', gainFix(c.gain, th.aim - mx)));
        } else if (ref > th.optHi) {
          items.push(item('warn', 'gain', 'Gain is hot', 'Typical loud peaks reach ' + ref + ' dBFS, above the top of your optimal range (' + th.optHi + ' dBFS). Lower the gain before it distorts.', gainFix(c.gain, th.aim - ref)));
        } else if (ref < th.optLo) {
          var fx = gainFix(c.gain, th.aim - ref);
          items.push(item('warn', 'gain', 'Gain is low', 'Typical loud peaks only reach ' + ref + ' dBFS, below the bottom of your optimal range (' + th.optLo + ' dBFS).' + (fx ? '' : ' The gain is already at its maximum: bring the mic closer to the source.'), fx));
        } else {
          items.push(item('ok', 'gain', 'Gain is in range', 'Typical loud peaks reach ' + ref + ' dBFS (optimal range ' + th.optLo + ' to ' + th.optHi + ' dBFS).'));
        }
      } else if (c.tx) {
        items.push(item('info', 'gain', 'Gain not checked yet', 'Needs some speech or singing in ' + win + ' to judge the level.'));
      }

      // signal strength
      if (hasSignal && st.linkedSec >= 10) {
        var weak = st.rssiAvg < th.weakRf, flagged = false;
        if (weak) {
          flagged = true;
          items.push(item('warn', 'rf', 'Weak signal', 'Averaged ' + st.rssiAvg + ' dBm in ' + win + ', below your ' + th.weakRf + ' dBm warning. Shure advises mounting the receiver antennas high, in line of sight of the transmitters and away from the performance area.'));
        } else if (st.rssiMin < th.weakRf - 10) {
          flagged = true;
          items.push(item('warn', 'rf', 'Signal dips', 'Fell to ' + st.rssiMin + ' dBm at its lowest in ' + win + ' (averaging ' + st.rssiAvg + ' dBm). A person or object may be blocking the path to the antennas at times.'));
        }
        if (Math.abs(st.aAvg - st.bAvg) > th.imbalance) {
          flagged = true;
          var lowA = st.aAvg < st.bAvg;
          items.push(item('warn', 'ant', 'Antenna imbalance', 'Antenna A averages ' + st.aAvg + ' dBm and B ' + st.bAvg + ' dBm, ' + r1(Math.abs(st.aAvg - st.bAvg)) + ' dB apart. Both antennas should see the transmitter: check the cable, connector and position of antenna ' + (lowA ? 'A' : 'B') + '.'));
        }
        if (!flagged) items.push(item('ok', 'rf', 'Signal is steady', 'Averaged ' + st.rssiAvg + ' dBm in ' + win + ' (lowest ' + st.rssiMin + ' dBm).'));
        if (c.tx) rssiList.push({ name: c.name || ('Ch ' + c.ch), v: st.rssiAvg });
      }

      // battery
      if (c.tx && c.battBars != null) {
        var low = c.battBars <= 1 || (c.battMins != null && c.battMins < th.battMins);
        var left = c.battMins != null ? ' (about ' + fmtMin(c.battMins) + ' left)' : '';
        if (c.battBars === 0) items.push(item('bad', 'batt', 'Battery empty', 'The transmitter is about to shut off' + left + '. Change it now.'));
        else if (low) items.push(item('warn', 'batt', 'Replace the battery soon', 'The transmitter battery is low' + left + '. Swap it before it drops out mid-service.'));
        else items.push(item('ok', 'batt', 'Battery is fine', (c.battMins != null ? 'About ' + fmtMin(c.battMins) + ' left.' : c.battBars + ' of 5 bars.')));
      }

      // output level, as chosen for this rig
      if (th.output !== 'any' && c.out && c.out !== th.output) {
        items.push(item('warn', 'out', 'Output level', 'Set to ' + (c.out === 'LINE' ? 'Line' : 'Mic') + ', but you said this rig expects ' + (th.output === 'LINE' ? 'Line' : 'Mic') + '. Shure says to set Mic or Line to suit the input it feeds.', { type: 'output', value: th.output }));
      }

      // does it still match its saved preset?
      var nm = String(c.name || '').toLowerCase(), pre = nm && presets.filter(function (p) { return String(p.name).toLowerCase() === nm; })[0];
      if (pre) {
        var diffs = [];
        if (pre.gain !== c.gain) diffs.push('gain ' + fmtDb(c.gain) + ' (preset ' + fmtDb(pre.gain) + ')');
        if (pre.output && c.out && pre.output !== c.out) diffs.push('output ' + c.out.toLowerCase() + ' (preset ' + pre.output.toLowerCase() + ')');
        if (diffs.length) items.push(item('info', 'preset', 'Differs from the "' + pre.name + '" preset', diffs.join(', ') + '. Restore it, or save this channel over the preset if the change was on purpose.', { type: 'preset', id: pre.id, name: pre.name }));
      }

      var worst = 0, anyOk = false;
      items.forEach(function (it) { if (it.level === 'bad' || it.level === 'warn') worst = Math.max(worst, RANK[it.level]); if (it.level === 'ok') anyOk = true; });
      res.level = worst === 3 ? 'bad' : worst === 2 ? 'warn' : (anyOk || c.tx) ? 'ok' : 'idle';
    });

    // across the whole rig
    if (linkedList.length >= 2) {
      var iss = spacingIssues(linkedList, th.minSep);
      if (iss.length) {
        var lvl = iss.some(function (i) { return i.level === 'bad'; }) ? 'bad' : 'warn';
        var shown = iss.slice(0, 4).map(function (i) { return i.text; }).join('. ');
        out.system.push(item(lvl, 'spacing', 'Frequency spacing', shown + (iss.length > 4 ? '. And ' + (iss.length - 4) + ' more.' : '.') + ' Shure advises keeping a frequency about 250 kHz or more from intermodulation products. Use a scan or Wireless Workbench to pick clearer frequencies.'));
      } else {
        out.system.push(item('ok', 'spacing', 'Frequencies are clear', 'No two linked channels are closer than ' + Math.round(th.minSep * 1000) + ' kHz, and no two- or three-transmitter intermodulation product lands within ' + Math.round(th.minSep * 1000) + ' kHz of another linked channel. This only checks the frequencies in use, so it does not replace a scan of the room.'));
      }
    }
    if (rssiList.length >= 2) {
      rssiList.sort(function (a, b) { return a.v - b.v; });
      var lo = rssiList[0], hi = rssiList[rssiList.length - 1];
      if (hi.v - lo.v > th.spread) {
        out.system.push(item('info', 'spread', 'Signal levels differ', hi.name + ' averages ' + hi.v + ' dBm and ' + lo.name + ' ' + lo.v + ' dBm, ' + r1(hi.v - lo.v) + ' dB apart (your limit is ' + th.spread + ' dB). Shure suggests similar signal levels across receivers; if one is much lower, look at its antennas, cables and placement.'));
      }
    }
    var open = (input.receivers || []).filter(function (r) { return r.online && r.lock === 'OFF'; });
    if (open.length) {
      out.system.push(item('info', 'lock', 'Front panel unlocked', open.map(function (r) { return r.name; }).join(', ') + (open.length > 1 ? ' have' : ' has') + ' no panel lock. An SLX-D can lock its menu (or menu and power) on the receiver itself so nobody changes a setting by accident.'));
    }
    return out;
  }

  return {
    DEFAULTS: DEFAULTS, LIMITS: LIMITS, GMIN: GMIN, GMAX: GMAX, CLIP_DBFS: CLIP_DBFS, ACTIVE_DBFS: ACTIVE_DBFS,
    clean: clean, mergeBuckets: mergeBuckets, downsample: downsample, summarize: summarize, analyze: analyze, spacingIssues: spacingIssues, recommend: recommend
  };
});
