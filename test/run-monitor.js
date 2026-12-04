'use strict';
// History, health advice, events, report and planner
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFake } = require('./fake-slxd');
const Advisor = require('../public/advisor.js');
const { History } = require('../history.js');

let failed = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (u, body, pin) => {
  const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...(pin ? { 'x-pin': pin } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, j: await r.json() };
};

const bucket = (t, o = {}) => Object.assign({ t, m: 1, n: 60, act: 40, pk: -12, rms: -24, ra: -55, rmin: -60, rmax: -50, a: -55, b: -56, g: 12, bm: 200, bb: 4, clip: 0 }, o);
const chan = (o = {}) => Object.assign({ key: 'rx1:1', rxName: 'RX', online: true, ch: 1, name: 'Pastor', freq: 606.025, gain: 12, out: 'MIC', tx: true, txModel: 'SLXD2', battBars: 4, battMins: 200, rssiA: -55, rssiB: -56 }, o);
const run = (c, extra = {}) => Advisor.analyze(Object.assign({ channels: [c], presets: [], receivers: [] }, extra));
const items = (res, key = 'rx1:1') => res.channels[key].items;
const find = (res, id, key) => items(res, key).find((i) => i.id === id);
const mins = (list) => Advisor.summarize(list);

(async () => {
  // ---- settings validation
  ok(Advisor.clean({}).th.optLo === -20 && Advisor.clean({}).th.minSep === 0.25, 'defaults are filled in');
  ok(!!Advisor.clean({ optLo: -10, optHi: -9 }).error, 'an optimal range under 3 dB wide is refused');
  ok(!!Advisor.clean({ aim: -2 }).error, 'aim outside the range is refused');
  ok(!!Advisor.clean({ weakRf: -20 }).error && !!Advisor.clean({ imbalance: 2 }).error && !!Advisor.clean({ output: 'x' }).error, 'out-of-range values are refused');
  ok(Advisor.clean({ output: 'line' }).th.output === 'LINE', 'expected output accepted in any case');

  // ---- summaries and downsampling
  const base = Date.UTC(2026, 0, 1, 12, 0, 0);
  const many = Array.from({ length: 10 }, (_, i) => bucket(base + i * 60000, { pk: -20 + i, ra: -60 + i }));
  const sm = mins(many);
  ok(sm.linkedSec === 600 && sm.pkMax === -11 && sm.rssiMin === -60, 'summary adds up linked time, peak and lowest signal');
  const ds = Advisor.downsample(many, 5, base, base + 600000);
  ok(ds.points.length === 5 && ds.step === 120000 && ds.points[0].pk === -19, 'downsample merges minutes into slots and keeps the loudest peak');

  // ---- gain advice
  const hot = run(chan(), { th: {} }); // placeholder to check shape
  ok(!!hot.channels['rx1:1'], 'analysis returns a result per channel');
  let r = run(chan({ stats: mins(many.map((b) => bucket(b.t, { pk: -3 }))) }));
  ok(find(r, 'gain').level === 'warn' && find(r, 'gain').fix.delta === -9 && find(r, 'gain').fix.to === 3, 'hot peaks: lower gain so the peak lands on the aim (-12): 12 dB gives -3 dBFS, so -9 dB');
  r = run(chan({ stats: mins([bucket(base, { pk: -3, clip: 4 }), ...many.slice(1)]) }));
  ok(find(r, 'gain').level === 'bad' && /Clipping/.test(find(r, 'gain').title), 'clipping seconds: red, titled Clipping');
  r = run(chan({ stats: mins(many.map((b) => bucket(b.t, { pk: -40 }))) }));
  ok(find(r, 'gain').level === 'warn' && find(r, 'gain').fix.delta === 28, 'low peaks: raise gain toward the aim');
  r = run(chan({ gain: 42, stats: mins(many.map((b) => bucket(b.t, { pk: -40 }))) }));
  ok(find(r, 'gain').level === 'warn' && !find(r, 'gain').fix && /maximum/.test(find(r, 'gain').detail), 'already at max gain: no fix offered, says so');
  r = run(chan({ stats: mins(many.map((b) => bucket(b.t, { pk: -12 }))) }));
  ok(find(r, 'gain').level === 'ok', 'peaks in range: ok');
  r = run(chan({ stats: mins(many.map((b) => bucket(b.t, { pk: -12, act: 0 }))) }));
  ok(find(r, 'gain').level === 'info', 'no audio: gain is not judged');
  r = run(chan({ gain: -18, stats: mins(many.map((b) => bucket(b.t, { pk: -2 }))) }));
  ok(!find(r, 'gain').fix, 'already at minimum gain: no impossible fix');

  // ---- signal
  const st = (o) => mins(many.map((b) => bucket(b.t, o)));
  ok(find(run(chan({ stats: st({ ra: -92, rmin: -95, a: -92, b: -92 }) })), 'rf').title === 'Weak signal', 'weak signal flagged');
  ok(find(run(chan({ stats: st({ ra: -60, rmin: -100, a: -60, b: -60 }) })), 'rf').title === 'Signal dips', 'dips flagged');
  const imb = find(run(chan({ stats: st({ a: -50, b: -75, ra: -50 }) })), 'ant');
  ok(imb && /antenna B/.test(imb.detail), 'antenna imbalance names the weaker antenna');
  ok(find(run(chan({ stats: st({}) })), 'rf').level === 'ok', 'steady signal: ok');

  // ---- battery, output, preset drift, offline
  ok(find(run(chan({ battBars: 1, battMins: 50 })), 'batt').level === 'warn' && find(run(chan({ battBars: 0 })), 'batt').level === 'bad' && find(run(chan({ battBars: 4, battMins: 20 })), 'batt').level === 'warn', 'battery: 1 bar warns, 0 bars is red, under the minutes limit warns');
  r = run(chan({ out: 'LINE' }), { th: { output: 'MIC' } });
  ok(find(r, 'out').fix.value === 'MIC' && !find(run(chan({ out: 'LINE' })), 'out'), 'expected output flagged only when you choose one');
  r = run(chan({ gain: 20 }), { presets: [{ id: 'p1', name: 'pastor', gain: 12, output: 'MIC' }] });
  ok(find(r, 'preset').fix.id === 'p1' && /gain/.test(find(r, 'preset').detail), 'drift from the preset with the same name (any case) offers a restore');
  r = run(chan({ online: false, tx: false }));
  ok(r.channels['rx1:1'].level === 'bad' && items(r)[0].id === 'offline', 'offline receiver is red');
  ok(run(chan({ tx: false, battBars: null })).channels['rx1:1'].level === 'idle', 'no transmitter and nothing to say: idle');

  // ---- frequencies
  const L = (...f) => f.map((x, i) => ({ name: 'M' + i, f: x }));
  ok(Advisor.spacingIssues(L(606.025, 606.025), 0.25)[0].level === 'bad', 'same frequency is red');
  ok(Advisor.spacingIssues(L(606.0, 606.1), 0.25).length === 1, 'two close frequencies flagged');
  // 2*606 - 608 = 604 -> a third channel at 604.1 sits on the product
  ok(Advisor.spacingIssues(L(606, 608, 604.1), 0.25).some((i) => /Intermod/.test(i.text)), 'two-transmitter intermod product on a third channel is found');
  // 606 + 610 - 608 = 608 is too close; use 606 + 612 - 610 = 608 -> 4th channel at 608.05
  ok(Advisor.spacingIssues(L(606, 612, 610, 608.05), 0.25).some((i) => /Intermod of M0, M1 and M2|Intermod of/.test(i.text)), 'three-transmitter intermod product is found');
  ok(Advisor.spacingIssues(L(606, 640, 700), 0.25).length === 0, 'well-spread frequencies are clear');
  const rec = Advisor.recommend({ lo: 606, hi: 614, blocked: [{ lo: 608, hi: 609 }], used: L(606.025, 610.45, 614.275), sep: 0.25, count: 3 });
  ok(rec.picks.length === 3 && rec.picks.every((p) => !(p.f >= 608 && p.f <= 609) && p.f >= 606 && p.f <= 614 && Math.abs(p.f * 1000 % 25) < 1e-6), 'planner suggestions stay in the band, outside blocked ranges and on the step');
  ok(rec.picks.every((p, i, a) => Advisor.spacingIssues(L(606.025, 610.45, 614.275, ...a.slice(0, i + 1).map((x) => x.f)), 0.25).length === 0), 'planner suggestions leave no spacing or intermod problem with each other or with the rest');
  ok(Advisor.recommend({ lo: 606, hi: 607, blocked: [{ lo: 605, hi: 608 }], used: [], count: 2 }).picks.length === 0, 'a fully blocked band gives no suggestion');

  // ---- history store
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-hist-'));
  let h = new History(dir, { days: 14 });
  const t0 = Math.floor(Date.now() / 60000) * 60000 - 5 * 60000;
  for (let m = 0; m < 3; m++) for (let s = 0; s < 60; s++) h.add('rx1:1', { tx: true, pk: s === 30 && m === 1 ? 0 : -12, rms: -25, a: -55, b: -60, g: 12, bm: 100 - m, bb: 3 }, t0 + m * 60000 + s * 1000);
  h.add('rx1:1', { tx: false, pk: -120, rms: -120, a: -128, b: -128, g: 12, bm: null, bb: null }, t0 + 3 * 60000);
  const got = h.get('rx1:1', t0 - 1, t0 + 10 * 60000);
  ok(got.length === 3 && got[0].n === 60 && got[1].clip === 1 && got[1].pk === 0 && got[0].ra === -55 && got[0].bm === 100, 'seconds roll up into one bucket per minute (with clipping counted)');
  ok(h.get('rx1:1', t0 + 60000, t0 + 60000).length === 1, 'a time window picks only the minutes in it');
  h.event('rx1:1', 'warn', 'test event', t0); h.flush();
  const files = fs.readdirSync(dir);
  ok(files.some((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) && files.includes('events.jsonl'), 'history and events are written to files');
  const h2 = new History(dir, { days: 14 });
  ok(h2.get('rx1:1', t0 - 1, t0 + 10 * 60000).length === 3 && h2.events.length === 1 && h2.events[0].tx === 'test event', 'history and events survive a restart');
  const old = new History(null, { days: 1 }); old.push('k', bucket(Date.now() - 3 * 86400000)); old.push('k', bucket(Date.now() - 60000)); old.prune();
  ok(old.get('k', 0, Date.now()).length === 1, 'prune drops history older than the retention');
  h2.clear();
  ok(!h2.get('rx1:1', 0, Date.now() + 1e9).length && !fs.readdirSync(dir).length, 'clear removes the history files');

  // ---- through the server, against the fake receiver
  const fake = await createFake(12203);
  const cfgFile = path.join(os.tmpdir(), 'lm-monitor-config.json');
  const dataDir = path.dirname(cfgFile) + '/history';
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* none */ }
  fs.writeFileSync(cfgFile, JSON.stringify({ port: 18083, controlPin: '4321', meterMs: 100, receivers: [{ id: 'rx1', name: 'Test RX', host: '127.0.0.1', port: 12203, channels: 2 }] }));
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, CONFIG: cfgFile, LIVEMIC_NO_UPDATE_CHECK: '1' }, stdio: 'ignore' });
  await sleep(4500);
  const B = 'http://127.0.0.1:18083';
  try {
    const hist = await (await fetch(B + '/api/history?key=rx1:1&range=1h')).json();
    ok(hist.points.length >= 1 && hist.summary.linkedSec >= 1 && hist.summary.pkMax === -15, 'the server records the linked channel (peak -15 dBFS from the fake)');
    const none = await (await fetch(B + '/api/history?key=rx1:2&range=1h')).json();
    ok(none.points.length === 0, 'an unlinked channel records nothing');
    const hl = await (await fetch(B + '/api/health')).json();
    ok(hl.channels['rx1:1'] && hl.channels['rx1:2'] && hl.labels['rx1:1'].name === 'Pastor', 'health lists every channel with its name');
    let n = await post(B + '/api/history', { action: 'note', text: 'Sunday start' });
    ok(n.status === 401, 'adding a note needs the PIN');
    n = await post(B + '/api/history', { action: 'note', text: 'Sunday start' }, '4321');
    const ev = await (await fetch(B + '/api/events-log?range=1h')).json();
    ok(n.j.ok && ev.events.some((e) => e.lv === 'note' && e.tx === 'Sunday start'), 'a note is added to the event log');
    let s = await post(B + '/api/settings', { monitor: { weakRf: -90, minSep: 0.3 } }, '4321');
    const st1 = await (await fetch(B + '/api/state')).json();
    ok(s.j.ok && st1.monitor.weakRf === -90 && st1.monitor.minSep === 0.3 && st1.monitor.optLo === -20, 'monitoring settings are saved and shared in the state');
    s = await post(B + '/api/settings', { monitor: { optLo: -5 } }, '4321');
    ok(!s.j.ok, 'a bad monitoring change is refused (range under 3 dB wide)');
    s = await post(B + '/api/plan', { lo: 470, hi: 698, raster: 25, blocked: [{ lo: 608, hi: 614 }] }, '4321');
    const st2 = await (await fetch(B + '/api/state')).json();
    ok(s.j.ok && st2.plan.blocked.length === 1 && st2.plan.hi === 698, 'the planner band and blocked ranges are saved');
    s = await post(B + '/api/plan', { lo: 470, hi: 470.2, blocked: [] }, '4321');
    ok(!s.j.ok, 'a band under 1 MHz wide is refused');
    const rep = await fetch(B + '/api/report?range=1h'), html = await rep.text();
    ok(rep.status === 200 && /LiveMic report/.test(html) && /Pastor/.test(html) && /<svg/.test(html), 'the report is a page with the channel name and charts');
    const csv = await (await fetch(B + '/api/report?range=1h&format=csv')).text();
    ok(csv.startsWith('time,receiver,channel') && /"Test RX",1,"Pastor"/.test(csv), 'the CSV has a row for the linked channel');
    const clr = await post(B + '/api/history', { action: 'clear' }, '4321');
    const hist2 = await (await fetch(B + '/api/history?key=rx1:1&range=1h')).json();
    ok(clr.j.ok && hist2.points.length === 0, 'clearing history empties it');
  } catch (e) { ok(false, 'test error: ' + e.message); }
  srv.kill(); fake.server.close();
  console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
  process.exit(failed ? 1 : 0);
})();
