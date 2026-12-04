/*
 * History store: one summary per minute per channel (while a transmitter is linked), kept in memory
 * and appended to day files (history/YYYY-MM-DD.jsonl) next to the config, plus an event log (events.jsonl).
 * With no folder given (demo mode) it only keeps things in memory.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Advisor = require('./public/advisor.js');

const DAY = 86400000;
const MAX_EVENTS = 5000;
const r1 = (v) => Math.round(v * 10) / 10;
const dayName = (t) => new Date(t).toISOString().slice(0, 10);

class History {
  constructor(dir, opts = {}) {
    this.dir = dir || null;
    this.days = opts.days || 14;
    this.buckets = new Map();      // key -> [bucket] oldest first
    this.open = new Map();         // key -> the minute being filled
    this.live = new Map();         // key -> last ~15 minutes, one entry per second
    this.events = [];
    this.pending = [];             // lines not yet written to disk
    this.pendingEvents = [];
    this.persist = !!dir;
    if (this.persist) this.load();
  }

  load() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const cutoff = Date.now() - this.days * DAY;
      fs.readdirSync(this.dir).sort().forEach((f) => {
        if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) return;
        let text; try { text = fs.readFileSync(path.join(this.dir, f), 'utf8'); } catch (e) { return; }
        text.split('\n').forEach((line) => {
          if (!line) return;
          try { const b = JSON.parse(line); if (b && b.k && b.t >= cutoff) this.push(b.k, b); } catch (e) { /* skip a damaged line */ }
        });
      });
      this.buckets.forEach((arr) => arr.sort((a, b) => a.t - b.t));
      const ef = path.join(this.dir, 'events.jsonl');
      if (fs.existsSync(ef)) {
        fs.readFileSync(ef, 'utf8').split('\n').forEach((line) => {
          if (!line) return;
          try { const e = JSON.parse(line); if (e && e.t >= cutoff) this.events.push(e); } catch (x) { /* skip */ }
        });
        this.events.sort((a, b) => a.t - b.t);
        if (this.events.length > MAX_EVENTS) this.events = this.events.slice(-MAX_EVENTS);
      }
    } catch (e) { this.persist = false; console.log('History cannot be saved (' + (e.code || e.message) + '). It will only be kept until LiveMic restarts.'); }
  }

  push(key, b) {
    const { k, ...rest } = b;
    let arr = this.buckets.get(key); if (!arr) { arr = []; this.buckets.set(key, arr); }
    arr.push(rest);
  }

  /** One reading per second per channel: { tx, pk, rms, a, b, g, bm, bb } */
  add(key, s, now) {
    let r = this.live.get(key); if (!r) { r = []; this.live.set(key, r); }
    const best = Math.max(s.a, s.b);
    r.push(s.tx ? [now, s.pk, s.rms, best, s.a, s.b] : [now, null, null, null, null, null]);
    if (r.length > 900) r.splice(0, r.length - 900);

    const minute = Math.floor(now / 60000) * 60000;
    let o = this.open.get(key);
    if (o && o.t !== minute) { this.close(key, o); this.open.delete(key); o = null; }
    if (!s.tx) return;
    if (!o) { o = { t: minute, n: 0, act: 0, pk: -120, rmsS: 0, raS: 0, rmin: 1e9, rmax: -200, aS: 0, bS: 0, g: s.g, bm: null, bb: null, clip: 0 }; this.open.set(key, o); }
    o.n++; o.rmsS += s.rms; o.raS += best; o.aS += s.a; o.bS += s.b; o.g = s.g;
    if (s.pk > o.pk) o.pk = s.pk;
    if (s.pk > Advisor.ACTIVE_DBFS) o.act++;
    if (s.pk >= Advisor.CLIP_DBFS) o.clip++;
    if (best < o.rmin) o.rmin = best;
    if (best > o.rmax) o.rmax = best;
    if (s.bm != null) { o.bm = s.bm; o.bb = s.bb; } else if (s.bb != null) { o.bb = s.bb; }
  }

  finish(o) {
    return { t: o.t, m: 1, n: o.n, act: o.act, pk: o.pk, rms: r1(o.rmsS / o.n), ra: r1(o.raS / o.n), rmin: o.rmin, rmax: o.rmax, a: r1(o.aS / o.n), b: r1(o.bS / o.n), g: o.g, bm: o.bm, bb: o.bb, clip: o.clip };
  }

  close(key, o) {
    if (!o.n) return;
    const b = this.finish(o);
    this.push(key, b);
    if (this.persist) this.pending.push({ day: dayName(b.t), line: JSON.stringify(Object.assign({ k: key }, b)) });
  }

  /** Write what is waiting to disk. */
  flush() {
    if (!this.persist) { this.pending = []; this.pendingEvents = []; return; }
    try {
      if (this.pending.length) {
        const byDay = {};
        this.pending.forEach((p) => { (byDay[p.day] = byDay[p.day] || []).push(p.line); });
        this.pending = [];
        Object.keys(byDay).forEach((d) => fs.appendFileSync(path.join(this.dir, d + '.jsonl'), byDay[d].join('\n') + '\n'));
      }
      if (this.pendingEvents.length) {
        const lines = this.pendingEvents.map((e) => JSON.stringify(e)).join('\n') + '\n';
        this.pendingEvents = [];
        fs.appendFileSync(path.join(this.dir, 'events.jsonl'), lines);
      }
    } catch (e) { this.pending = []; this.pendingEvents = []; }
  }

  /** Buckets for a channel in [from, to], including the minute still being filled. */
  get(key, from, to) {
    const arr = this.buckets.get(key) || [];
    let out = arr.filter((b) => b.t + 60000 > from && b.t <= to);
    const o = this.open.get(key);
    if (o && o.n && o.t + 60000 > from && o.t <= to) out = out.concat([this.finish(o)]);
    return out;
  }

  keys() { return Array.from(new Set([...this.buckets.keys(), ...this.open.keys()])); }

  /** Add ready-made buckets (demo mode). */
  seed(key, list) { list.forEach((b) => this.push(key, b)); }

  event(key, level, text, now = Date.now()) {
    const e = { t: now, k: key || '', lv: level, tx: String(text).slice(0, 200) };
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    if (this.persist) this.pendingEvents.push(e);
    return e;
  }

  listEvents({ from = 0, to = Infinity, limit = 200 } = {}) {
    const out = this.events.filter((e) => e.t >= from && e.t <= to);
    return out.slice(-limit);
  }

  prune() {
    const cutoff = Date.now() - this.days * DAY;
    this.buckets.forEach((arr, k) => {
      const i = arr.findIndex((b) => b.t >= cutoff);
      const kept = i < 0 ? [] : arr.slice(i);
      if (kept.length) this.buckets.set(k, kept); else this.buckets.delete(k);
    });
    this.events = this.events.filter((e) => e.t >= cutoff);
    if (!this.persist) return;
    try {
      fs.readdirSync(this.dir).forEach((f) => {
        const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
        if (m && Date.parse(m[1] + 'T23:59:59Z') < cutoff) fs.unlinkSync(path.join(this.dir, f));
      });
      const ef = path.join(this.dir, 'events.jsonl');
      if (fs.existsSync(ef)) fs.writeFileSync(ef, this.events.map((e) => JSON.stringify(e)).join('\n') + (this.events.length ? '\n' : ''));
    } catch (e) { /* leave the files */ }
  }

  clear() {
    this.buckets.clear(); this.open.clear(); this.live.clear(); this.events = []; this.pending = []; this.pendingEvents = [];
    if (!this.persist) return;
    try {
      fs.readdirSync(this.dir).forEach((f) => { if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) || f === 'events.jsonl') fs.unlinkSync(path.join(this.dir, f)); });
    } catch (e) { /* none */ }
  }
}

module.exports = { History };
