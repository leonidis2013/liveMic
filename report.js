/*
 * Printable report (one self-contained HTML page) and CSV export, built from the history store.
 */
'use strict';
const Advisor = require('./public/advisor.js');
const Charts = require('./public/charts.js');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pad = (n) => (n < 10 ? '0' : '') + n;
const stamp = (t) => { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const dur = (sec) => { const m = Math.round(sec / 60), h = Math.floor(m / 60); return h ? h + ' h ' + pad(m % 60) + ' min' : m + ' min'; };
const RANGE_TEXT = { '1h': 'last hour', '6h': 'last 6 hours', '24h': 'last 24 hours', '7d': 'last 7 days', '14d': 'last 14 days', '30d': 'last 30 days', '60d': 'last 60 days' };

const COLORS = { acc: '#2563d6', teal: '#0f9488', warn: '#cf9a10', bad: '#d63232', ok: '#23a056' };
const CSS = `
:root{--bg:#fff;--fg:#18202b;--dim:#586474;--line:#d3dae3;--card:#f4f6f9}
*{box-sizing:border-box}body{margin:0;background:#e9edf2;color:var(--fg);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.page{max-width:900px;margin:0 auto;background:var(--bg);padding:28px 32px}
h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 8px;padding-bottom:4px;border-bottom:2px solid var(--fg)}h3{font-size:14px;margin:18px 0 6px}
.sub{color:var(--dim);font-size:13px}.note{color:var(--dim);font-size:12px}
table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{background:var(--card);font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--dim)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.lv{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;background:#97a1ae}.lv.bad{background:#d63232}.lv.warn{background:#cf9a10}.lv.ok{background:#23a056}
.fnd{margin:0;padding:0;list-style:none}.fnd li{padding:6px 0;border-bottom:1px solid var(--line)}.fnd b{font-weight:600}.fnd span{display:block;color:var(--dim);font-size:12.5px;margin-left:15px}
.chan{break-inside:avoid;margin-bottom:8px}
.banner{background:#fff4d6;border:1px solid #cf9a10;border-radius:6px;padding:8px 10px;margin:12px 0;font-size:13px}
@media print{body{background:#fff}.page{padding:0;max-width:none}h2{break-after:avoid}.chan{break-inside:avoid}}
`;

function build(o) {
  const { receivers, history, th, presets, from, to } = o;
  const names = {}, chans = [];
  receivers.forEach((rx) => rx.channels.forEach((c) => {
    const key = rx.id + ':' + c.ch;
    names[key] = (rx.name + ' · ' + (c.name || ('Ch ' + c.ch)));
    chans.push({ key, rx, c });
  }));

  if (o.format === 'csv') return { type: 'text/csv; charset=utf-8', body: csv(o, chans, names) };

  const rows = [], charts = [], channelInputs = [];
  chans.forEach(({ key, rx, c }) => {
    const raw = history.get(key, from, to), st = Advisor.summarize(raw);
    channelInputs.push({ key, rxName: rx.name, online: rx.status === 'ok', ch: c.ch, name: c.name, freq: c.freq, gain: c.gain, out: c.out, tx: c.tx, txModel: c.txModel, battBars: c.battBars, battMins: c.battMins, rssiA: c.rssiA, rssiB: c.rssiB, stats: st });
    rows.push({ key, rx, c, st });
    if (raw.length) {
      const d = Advisor.downsample(raw, 160, from, to);
      const sp = Charts.channelSpecs(d.points, { from, to, step: d.step, th, colors: COLORS, width: 840, height: 170 });
      charts.push(`<div class="chan"><h3>${esc(names[key])}</h3>${Charts.svg(sp.signal)}${Charts.svg(sp.audio)}${sp.hasBattery ? Charts.svg(sp.battery) : ''}</div>`);
    }
  });

  const analysis = Advisor.analyze({ th, windowLabel: 'this period', presets, receivers: receivers.map((r) => ({ id: r.id, name: r.name, online: r.status === 'ok', lock: r.lock })), channels: channelInputs });
  const findings = [];
  chans.forEach(({ key }) => (analysis.channels[key] ? analysis.channels[key].items : []).forEach((it) => {
    if (it.level === 'bad' || it.level === 'warn' || it.level === 'info') findings.push({ lv: it.level, who: names[key], title: it.title, detail: it.detail, fix: it.fix });
  }));
  analysis.system.forEach((it) => { if (it.level !== 'ok') findings.push({ lv: it.level, who: 'Whole rig', title: it.title, detail: it.detail }); });
  const okSystem = analysis.system.filter((i) => i.level === 'ok');
  const events = history.listEvents({ from, to, limit: 300 });
  const evName = (k) => names[k] || (receivers.find((r) => r.id === k) || {}).name || '';

  const table = rows.map(({ key, rx, c, st }) => `<tr><td>${esc(names[key])}</td><td class="n">${c.freq ? c.freq.toFixed(3) : '—'}</td>
    <td class="n">${st.linkedSec ? dur(st.linkedSec) : '—'}</td>
    <td class="n">${st.rssiAvg != null ? st.rssiAvg + ' / ' + st.rssiMin : '—'}</td>
    <td class="n">${st.pkMax != null && st.actSec ? st.pkMax + (st.pkRef != null ? ' / ' + st.pkRef : '') : '—'}</td>
    <td class="n">${st.clipSec || (st.linkedSec ? 0 : '—')}</td>
    <td class="n">${c.gain > 0 ? '+' : ''}${c.gain} dB ${c.out === 'LINE' ? 'Line' : 'Mic'}</td>
    <td class="n">${st.battStart != null ? Math.round(st.battStart) + ' → ' + Math.round(st.battEnd) + ' min' : '—'}</td></tr>`).join('');

  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LiveMic report ${esc(stamp(to))}</title><style>${CSS}</style></head><body><div class="page">
<h1>LiveMic report</h1>
<div class="sub">${esc(stamp(from))} to ${esc(stamp(to))} (${esc(RANGE_TEXT[o.rangeKey] || o.rangeKey)}) · ${receivers.length} receiver${receivers.length === 1 ? '' : 's'} · LiveMic v${esc(o.version)}</div>
${o.demo ? '<div class="banner">This report was made from simulated demo data.</div>' : ''}
<h2>Summary</h2>
<table><thead><tr><th>Channel</th><th class="n">MHz</th><th class="n">Linked</th><th class="n">Signal dBm<br>avg / low</th><th class="n">Peak dBFS<br>max / typical</th><th class="n">Clip s</th><th class="n">Now</th><th class="n">Battery</th></tr></thead><tbody>${table || '<tr><td colspan="8">No receivers.</td></tr>'}</tbody></table>
<h2>Recommendations</h2>
${findings.length ? '<ul class="fnd">' + findings.map((f) => `<li><span style="margin:0;display:block"><i class="lv ${f.lv}"></i><b>${esc(f.who)}: ${esc(f.title)}</b></span><span>${esc(f.detail)}${f.fix && f.fix.type === 'gain' ? ' Suggested gain: ' + (f.fix.to > 0 ? '+' : '') + f.fix.to + ' dB.' : ''}</span></li>`).join('') + '</ul>' : '<div class="note">Nothing needs attention in this period.</div>'}
${okSystem.map((i) => `<div class="note" style="margin-top:6px"><i class="lv ok"></i>${esc(i.title)}: ${esc(i.detail)}</div>`).join('')}
<h2>Trends</h2>
${charts.join('') || '<div class="note">No transmitter was linked in this period.</div>'}
<h2>Events</h2>
${events.length ? '<table><thead><tr><th>Time</th><th>Where</th><th>What</th></tr></thead><tbody>' + events.map((e) => `<tr><td style="white-space:nowrap">${esc(stamp(e.t))}</td><td>${esc(evName(e.k))}</td><td><i class="lv ${e.lv === 'bad' ? 'bad' : e.lv === 'warn' ? 'warn' : ''}"></i>${e.lv === 'note' ? '<b>Note:</b> ' : ''}${esc(e.tx)}</td></tr>`).join('') + '</tbody></table>' : '<div class="note">No events in this period.</div>'}
<h2>About these numbers</h2>
<div class="note">Peak levels are in dBFS and signal strength in dBm, as reported by the receivers. The optimal peak range (${th.optLo} to ${th.optHi} dBFS), the weak-signal level (${th.weakRf} dBm), the antenna imbalance limit (${th.imbalance} dB) and the low-battery warning (${th.battMins} min) are LiveMic settings you can change, not Shure specifications. Shure gives no numeric gain target: it says to keep the receiver's audio indicator in its optimal range and to lower the gain if the sound distorts. SLX-D transmitters cannot have their gain changed from here, so the receiver gain is the setting to adjust. Frequency checks cover the channels linked at the time of the report and do not replace a scan of the room.</div>
</div></body></html>`;
  return { type: 'text/html; charset=utf-8', body };
}

function csv(o, chans, names) {
  const { history, from, to } = o;
  const spanMin = (to - from) / 60000, stepMin = spanMin <= 1500 ? 1 : spanMin <= 10080 * 1.01 ? 5 : 15;
  const q = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
  const lines = ['time,receiver,channel,name,linked_seconds,peak_dbfs_max,rms_dbfs_avg,signal_dbm_avg,signal_dbm_min,antenna_a_dbm_avg,antenna_b_dbm_avg,gain_db,battery_minutes,clip_seconds'];
  chans.forEach(({ key, rx, c }) => {
    const raw = history.get(key, from, to);
    const pts = stepMin === 1 ? raw : Advisor.downsample(raw, Math.ceil(spanMin / stepMin), from, to).points;
    pts.forEach((b) => {
      lines.push([q(stamp(b.t)), q(rx.name), c.ch, q(c.name), b.n, b.pk, b.rms, b.ra, b.rmin, b.a, b.b, b.g, b.bm == null ? '' : b.bm, b.clip || 0].join(','));
    });
  });
  return lines.join('\r\n') + '\r\n';
}

module.exports = { build };
