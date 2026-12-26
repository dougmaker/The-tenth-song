'use strict';
/* The Tenth Song: multiplayer server.
   One Node process, no npm install needed. It serves the game page and carries the multiplayer traffic on the same port.
     node server.js                 LAN server (works without internet)
     node server.js --online        the same, plus a Cloudflare Quick Tunnel with a public address
   Options: --port 8787   --name "My phone"   --no-discovery   --data folder
            --reset-password "Name"      gives an account a new password and prints it
   Worlds, characters, accounts, friends and messages are saved in one SQLite file, tenth-song.db, next to this program,
   or in the folder named by --data or the DATA_DIR variable (on Railway: the volume, /app/data). */
const http = require('http'), https = require('https'), net = require('net'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), dgram = require('dgram'), zlib = require('zlib'), { spawn, execFile } = require('child_process');
const openStore = require('./store'), openSocial = require('./social');
const { WebSocketServer } = require('./vendor/ws');

const PROTO = 4, ROOT = __dirname;
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true };
const PORT = +opt('port', process.env.PORT || 8787), ONLINE = !!opt('online', false), DIR = opt('data', process.env.DATA_DIR), DATA = path.resolve(ROOT, String(DIR || '.')), OLD = DIR ? DATA : path.join(ROOT, 'worlds'), UDP_PORT = +opt('udp', 41235), GRACE = +opt('grace', 20000);
const SRV_NAME = String(opt('name', os.hostname() && os.hostname() !== 'localhost' ? os.hostname() : 'This phone')).slice(0, 32), SRV_ID = crypto.randomBytes(6).toString('hex');
/* the clock everyone's movement is timed with, and an optional relay for direct lines (--turn "turn:host:3478 user password") */
const clock = () => Math.round(performance.now() * 10) / 10, TURN = (t => t && t !== true ? { urls: [String(t).split(/\s+/)[0]], username: String(t).split(/\s+/)[1] || '', credential: String(t).split(/\s+/)[2] || '' } : null)(opt('turn', ''));
/* on Railway the server is already public at its own domain, so it needs no tunnel and has no local network to advertise */
const HOSTED = !ONLINE && process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : null;
const status = { tunnel: ONLINE ? 'starting' : 'off', url: HOSTED, ready: !!HOSTED, https: false, started: Date.now() };
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

/* ---------- small helpers ---------- */
const AB = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', rnd = n => { let s = ''; for (const b of crypto.randomBytes(n)) s += AB[b % AB.length]; return s };
const clean = (s, n) => String(s === undefined || s === null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex').slice(0, 24);
const num = v => typeof v === 'number' && isFinite(v);
function lanIPs() {
  if (HOSTED) return [];
  const out = new Set; try { for (const l of Object.values(os.networkInterfaces())) for (const a of l) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.')) out.add(a.address) } catch (e) { }
  for (const a of extraIPs) out.add(a);
  const rank = a => /^192\.168\./.test(a) ? 0 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 1 : /^10\./.test(a) ? 2 : 3;
  return [...out].sort((a, b) => rank(a) - rank(b));
}
const extraIPs = new Set;
/* some Android builds refuse to list interfaces, so ifconfig is a second source */
execFile('ifconfig', { timeout: 4000 }, (e, so) => { for (const m of String(so || '').matchAll(/inet (?:addr:)?(\d+\.\d+\.\d+\.\d+)/g)) if (!m[1].startsWith('127.') && !m[1].startsWith('169.254.')) extraIPs.add(m[1]) });

/* ---------- worlds ---------- */
const HOURS = 24 / 1260;                       // world hours per real second, the same rate as the single-player game
const SEASON_W = [['clear', 'clear', 'cloud', 'rain', 'rain', 'storm'], ['clear', 'clear', 'clear', 'cloud', 'storm', 'storm'], ['clear', 'cloud', 'cloud', 'rain', 'rain', 'storm'], ['clear', 'cloud', 'cloud', 'rain', 'storm', 'storm']];
const worlds = new Map;
/* a change of hands carries the latest position, so the new device never judges it by an old one */
const eoMsg = e => ({ t: 'eo', id: e.id, p: e.own, x: e.x, y: e.y, z: e.z });
/* how many wild creatures live here, against the usual number */
/* the width of the land in kilometres, 0 for a land without an end */
const wsize = v => [0, 40, 75, 100, 200].includes(+v) && v !== null && v !== '' ? +v : 40;
const rate = v => { v = +v; return v > 0 ? Math.min(3, Math.max(.25, v)) : 1 };
class World {
  constructor(o) {
    Object.assign(this, { id: o.id, name: o.name, code: o.code, hostName: o.hostName, hostTok: o.hostTok, max: o.max || 8, priv: !!o.priv, seed: o.seed, gv: o.gv === undefined ? 3 : o.gv, created: o.created || Date.now(), rev: o.rev || 1, h: o.h === undefined ? 8.2 : o.h, wx: o.wx || { w: 'clear', wi: 0, left: 150 }, vr: o.vr || 45, pvp: !!o.pvp, sr: rate(o.sr), ws: wsize(o.ws), chat: o.chat || [], tun: o.tun || [], people: o.people || {}, closed: !!o.closed, played: o.played || Date.now(), inv: o.inv || {} });
    this.kv = new Map(o.kv || []); this.cl = new Map; this.ents = new Map; this.locks = new Map; this.sleep = new Set; this.conn = 0; this.dirty = false; this.clkT = 0; this.jk = new Map; this.jp = new Set; this.ts = this.tun.length; this.hd = false;
  }
  get day() { return Math.floor(this.h / 24) + 1 }
  live() { let n = 0; for (const c of this.cl.values()) if (!c.lost) n++; return n }
  info() { return { id: this.id, name: this.name, host: this.hostName, players: this.live(), max: this.max, locked: this.priv, pvp: this.pvp, sr: this.sr, ws: this.ws, day: this.day, status: this.closed ? 'closed' : this.live() >= this.max ? 'full' : this.live() ? 'playing' : 'waiting' } }
  /* everything about a world except its contents and its people, which have tables of their own */
  headO() { return { v: 2, name: this.name, code: this.code, hostName: this.hostName, hostTok: this.hostTok, max: this.max, priv: this.priv, seed: this.seed, gv: this.gv, created: this.created, played: this.played, rev: this.rev, h: +this.h.toFixed(4), wx: this.wx, vr: this.vr, pvp: this.pvp, sr: this.sr, ws: this.ws, chat: this.chat.slice(-100), closed: this.closed, inv: this.inv } }
  /* every change waits here for less than a third of a second and is then written, so a phone that kills this program loses almost nothing */
  get due() { return !this.gone && (this.hd || this.jk.size > 0 || this.jp.size > 0 || this.ts < this.tun.length) }
  write() { for (const [k, v] of this.jk) S.state(this.id, k, v); for (let i = this.ts; i < this.tun.length; i++) S.tunnel(this.id, i, this.tun[i]); for (const t of this.jp) if (this.people[t]) S.person(this.id, t, this.people[t]); if (this.hd) S.head(this.id, this.headO()); else S.rev(this.id, this.rev) }
  written() { this.jk.clear(); this.jp.clear(); this.ts = this.tun.length; this.hd = false }
  save() { this.hd = true; this.dirty = false; flush() }
  set(k, v) { if (v === null || v === undefined) v = null; this.kv.set(k, { v, r: ++this.rev }); this.dirty = true; if (k[0] !== '~') this.jk.set(k, v) }
  get(k) { const e = this.kv.get(k); return e ? e.v : null }
  all(m, not) { const s = JSON.stringify(m); for (const c of this.cl.values()) if (c !== not) c.raw(s) }
  clock() { return { t: 'clk', h: this.h, w: this.wx.w, wi: this.wx.wi, run: this.live() ? 1 : 0 } }
  tick(dt) {
    if (!this.live()) return; this.h += dt * HOURS; this.dirty = true;
    if ((this.wx.left -= dt) < 0) { const s = Math.floor((this.day - 1) / 5) % 4; this.wx.left = 110 + Math.random() * 130; this.wx.wi += 1 + (Math.random() < .3 ? 1 : 0); this.wx.w = SEASON_W[s][this.wx.wi % 6]; this.clkT = 0 }
    if ((this.clkT -= dt) <= 0) { this.clkT = 4; this.all(this.clock()) }
  }
  /* everyone in bed: jump to the next 06:36, exactly where the single-player bed wakes you */
  trySleep() {
    const n = this.live(); let s = 0; for (const c of this.cl.values()) if (!c.lost && this.sleep.has(c.p)) s++;
    this.all({ t: 'sleep', n: s, of: n });
    if (n && s >= n) { const d = this.h % 24; this.h += d < 6.6 ? 6.6 - d : 30.6 - d; this.sleep.clear(); this.wx.left = Math.min(this.wx.left, 30); this.dirty = true; this.all(this.clock()); this.all({ t: 'wake' }) }
  }
  /* an entity whose simulator left goes to the nearest player who can still see it */
  rehome(e, not) {
    let b = null, bd = 1e9; for (const c of this.cl.values()) { if (c.p === not || c.lost || c.away || !c.pos || c.zn !== e.zn) continue; const d = Math.hypot(c.pos[0] - e.x, c.pos[2] - e.z); if (d < bd) { bd = d; b = c } }
    if (b && bd < (e.r || 240)) { e.own = b.p; e.lk = 0; this.all(eoMsg(e)); return true }
    this.ents.delete(e.id); this.all({ t: 'eg', id: e.id }); return false
  }
  release(p, pets) { for (const e of [...this.ents.values()]) if (e.own === p) { if (e.pet) { if (pets) { this.ents.delete(e.id); this.all({ t: 'eg', id: e.id }) } } else this.rehome(e, p) } for (const [k, l] of [...this.locks]) if (l === p) this.locks.delete(k); this.sleep.delete(p) }
  host() { for (const c of this.cl.values()) if (!c.lost && c.tok === this.hostTok) return c; let b = null; for (const c of this.cl.values()) if (!c.lost && (!b || c.since < b.since)) b = c; return b }
  hostMsg() { const h = this.host(); this.all({ t: 'hostis', p: h ? h.p : 0 }) }
  drop(c, why) {
    if (this.cl.get(c.p) !== c) return; clearTimeout(c.lostT); this.cl.delete(c.p); this.release(c.p, true); this.all({ t: 'left', p: c.p, name: c.name, why }); this.hostMsg(); if (this.live()) this.trySleepIf(); else this.save(); if (c.acc) A.around(c.acc); news(this);
    log(c.name + ' left "' + this.name + '" (' + why + '), ' + this.live() + '/' + this.max + ' playing')
  }
  trySleepIf() { if (this.sleep.size) this.trySleep() }
  say(m) { m.at = Date.now(); m.id = ++this.rev; this.chat.push(m); if (this.chat.length > 100) this.chat.shift(); this.hd = true; const s = JSON.stringify(Object.assign({ t: 'chat' }, m)); for (const c of this.cl.values()) if (!m.a || !A.blocked(c.acc, m.a)) c.raw(s) }
}
/* ---------- storage and accounts ---------- */
const S = openStore(DATA, OLD, log);
if (opt('reset-password', false)) { openSocial(S, { hash, clean, worlds, log, kick() { } }).reset(String(opt('reset-password'))).then(r => { console.log(r ? 'New password for ' + r.name + ':  ' + r.pw + '\nSign in with it, then change it under Account.' : 'No account has that name.'); S.close(); process.exit(r ? 0 : 1) }) }
else { const p = S.busy(); if (p) { console.error('The server is already running in another window (process ' + p + '), with the same worlds. Stop that one first.'); process.exit(1) } S.alive() }
const RESET = !!opt('reset-password', false);
if (!RESET) { S.importOld(o => new World(o).headO()); for (const id of S.ids()) try { worlds.set(id, new World(S.load(id))) } catch (e) { log('Skipped a damaged world', id, e.message) } }
let flushErr = 0;
function flush() { const l = [...worlds.values()].filter(w => w.due); if (!l.length) return true; try { S.tx(() => { for (const w of l) w.write() }); for (const w of l) w.written(); flushErr = 0; return true } catch (e) { if (Date.now() - flushErr > 30000) { flushErr = Date.now(); log('Could not save: ' + e.message + '. Trying again. Is the storage of this phone full?') } return false } }
/* an account that signs out elsewhere, or is deleted, also leaves its worlds */
const A = openSocial(S, { hash, clean, worlds, log, kick(id, but) { for (const w of worlds.values()) for (const c of [...w.cl.values()]) if (c.acc === id && c.sh !== but) { if (c.ws) { fail(c.ws, 'session', 'You were signed out on this device. Sign in again.'); c.ws.cl = null } w.drop(c, 'signed out') } } });
const news = w => { for (const c of w.cl.values()) if (c.acc) A.around(c.acc) };
const byCode = c => { c = normCode(c); for (const w of worlds.values()) if (normCode(w.code) === c) return w; return null };
function createWorld(b) {
  const name = clean(b.name, 32); if (!name) return { err: 'name', msg: 'Give the world a name first.' };
  if (!b.tok || String(b.tok).length < 16) return { err: 'id', msg: 'Your player identity is missing. Reload the page.' };
  if (worlds.size >= 60) return { err: 'many', msg: 'This server already holds 60 worlds. Delete one first.' };
  const me = A.who(b.tok); if (!me.key) return { err: 'session', msg: 'You were signed out. Sign in again.' };
  let id, code; do id = 'W' + rnd(6); while (worlds.has(id)); do code = rnd(3) + '-' + rnd(3); while (byCode(code));
  const seed = Number.isInteger(b.seed) && b.seed > 0 ? b.seed % 1e8 : 1 + Math.floor(Math.random() * 99999998);
  const w = new World({ id, name, code, hostName: me.acc ? A.name(me.acc) : clean(b.host, 20) || 'Host', hostTok: me.key, max: Math.min(16, Math.max(2, Math.floor(+b.max) || 8)), priv: !!b.priv, pvp: !!b.pvp, sr: rate(b.sr), ws: wsize(b.ws === undefined ? 40 : b.ws), seed, gv: 4 }); worlds.set(id, w); w.save(); log('World created: "' + name + '", code ' + code);
  return { ok: 1, id, code, world: w.info() }
}

/* ---------- connected players ---------- */
const VOL = 96 * 1024;                          // skip position updates for a client whose line is this far behind
class Client {
  constructor(ws, w, m) { this.w = w; this.ws = ws; this.p = 0; this.since = Date.now(); this.pos = null; this.zn = ''; this.st = null; this.away = 0; this.lost = 0; this.chatT = []; this.name = m.name; this.tok = m.tok; this.look = m.look }
  raw(s) { if (this.ws && this.ws.readyState === 1) this.ws.send(s) }
  vol(s) { if (this.ws && this.ws.readyState === 1 && this.ws.bufferedAmount < VOL) this.ws.send(s) }
  send(m) { this.raw(JSON.stringify(m)) }
  pub() { return { p: this.p, name: this.name, look: this.look, st: this.st, eq: this.eq || null, away: this.away, lost: this.lost, acc: this.acc || 0 } }
}
const fail = (ws, code, msg) => { try { ws.send(JSON.stringify({ t: 'err', code, msg })); ws.close(4000, code) } catch (e) { } };
function join(ws, m) {
  if (m.v !== PROTO) return fail(ws, 'version', 'This page and the server are different versions. Reload the page from the server address.');
  const tok = String(m.tok || ''); if (tok.length < 16) return fail(ws, 'id', 'Your player identity is missing. Reload the page.');
  let w = m.world ? worlds.get(String(m.world)) : null, viaCode = false; if (m.code !== undefined) { w = byCode(m.code); viaCode = true; if (!w) return fail(ws, 'code', 'No world on this server uses that code. Check it and try again.') }
  if (!w) return fail(ws, 'gone', 'That world no longer exists on this server.');
  const me0 = A.who(tok), th = me0.key; if (!th) return fail(ws, 'session', 'You were signed out. Sign in again.');
  const isHost = th === w.hostTok, known = !!w.people[th] || !!w.inv[th];
  if (w.people[th] && w.people[th].ban) return fail(ws, 'kicked', 'The host removed you from this world.');
  if (w.closed) { if (!isHost) return fail(ws, 'closed', 'The host has closed this world.'); w.closed = false; w.dirty = true }
  if (w.priv && !viaCode && !isHost && !known) return fail(ws, 'private', 'This world is private. Join it with its code.');
  let c = null, resumed = false; for (const o of w.cl.values()) if (o.tok === th) c = o;
  if (!c && w.live() >= w.max) return fail(ws, 'full', 'This world is full (' + w.max + ' of ' + w.max + ' players).');
  let name = me0.acc ? A.name(me0.acc) : clean(m.name, 20) || 'Traveller'; if (!me0.acc && A.taken(name)) name = name.slice(0, 12).trim() + ' (guest)'; const look = m.look && typeof m.look === 'object' ? m.look : null;
  if (c) { // same person again: a reconnect, or a second window. The newest connection wins.
    resumed = true; clearTimeout(c.lostT); const old = c.ws; if (old && old !== ws && old.readyState <= 1) { try { old.send(JSON.stringify({ t: 'err', code: 'dup', msg: 'You joined this world from another window, so this one was disconnected.' })) } catch (e) { } old.cl = null; old.close(4001, 'dup') } c.ws = ws; c.lost = 0; c.name = name; if (look) c.look = look; w.release(c.p, false)
  } else { c = new Client(ws, w, { name, tok: th, look }); let p = 1; while (w.cl.has(p)) p++; c.p = p; w.cl.set(p, c) }
  ws.cl = c; ws.alive = true; c.own = isHost; c.acc = me0.acc; c.sh = me0.h; c.base = ++w.conn; const me = w.people[th] || (w.people[th] = { name }); me.name = name; me.seen = Date.now(); if (isHost) w.hostName = name; w.played = Date.now(); w.hd = true; w.jp.add(th);
  const since = m.rev && m.world === w.id && m.rev <= w.rev ? m.rev : 0, kv = []; for (const [k, e] of w.kv) if (e.r > since && (since || e.v !== null)) kv.push([k, e.v]);
  const h = w.host();
  c.send({ t: 'welcome', n: clock(), v: PROTO, p: c.p, base: c.base, resumed, since, rev: w.rev, w: { id: w.id, name: w.name, code: w.code, seed: w.seed, gv: w.gv, max: w.max, vr: w.vr, priv: w.priv, pvp: w.pvp, sr: w.sr, ws: w.ws, hostName: w.hostName, on: ONLINE || HOSTED ? 1 : 0, turn: TURN || undefined }, name, acc: c.acc, mine: isHost, host: h ? h.p : 0, clk: w.clock(), kv, tun: w.tun, ents: [...w.ents.values()], players: [...w.cl.values()].filter(o => o !== c).map(o => o.pub()), chat: c.acc ? w.chat.filter(m => !A.blocked(c.acc, m.a)) : w.chat, me: me.data || null, pub: status.url });
  w.all({ t: 'join', pl: c.pub(), re: resumed ? 1 : 0 }, c); w.hostMsg(); w.all(w.clock()); news(w);
  log(name + (resumed ? ' reconnected to "' : ' joined "') + w.name + '", ' + w.live() + '/' + w.max + ' playing')
}

/* ---------- messages ---------- */
const eJson = e => JSON.stringify(e);
const H = {
  /* movement: relayed at once, filtered by distance. a = player, e = creatures this client simulates */
  s(c, m, w) {
    const a = m.a; let ps = null; if (Array.isArray(a) && num(a[0]) && num(a[1]) && num(a[2])) { c.st = a; c.pos = [a[0] / 100, a[1] / 100, a[2] / 100]; c.zn = typeof m.z === 'string' ? m.z.slice(0, 24) : ''; ps = JSON.stringify(a) }
    const tn = Date.now(), wt = c.wt || (c.wt = new Map), es = []; if (Array.isArray(m.e)) for (const q of m.e) { if (!Array.isArray(q)) continue; const e = w.ents.get(q[0]); if (!e || e.own !== c.p || !num(q[1]) || !num(q[2]) || !num(q[3])) continue; e.x = q[1] / 100; e.y = q[2] / 100; e.z = q[3] / 100; e.s = q; es.push([e.x, e.z, eJson(q), e.zn]) }
    const z = c.zn ? ',"z":' + JSON.stringify(c.zn) : '', hd = '{"t":"s","p":' + c.p + ',"ts":' + (num(m.ts) ? m.ts : 0) + z;
    for (const o of w.cl.values()) {
      if (o === c || o.lost || !o.pos) { if (o !== c && !o.lost && ps && !o.pos) o.vol(hd + ',"a":' + ps + '}'); continue }
      const far = c.pos ? o.zn !== c.zn || Math.hypot(o.pos[0] - c.pos[0], o.pos[2] - c.pos[2]) > 420 : true, last = wt.get(o) || 0; if (tn - last < (far ? 580 : o.dx && o.dx.has(c.p) ? 180 : 0) && !(far && es.length)) continue; const sp = ps && (!far || tn - last >= 580); if (sp) wt.set(o, tn); let el = ''; for (const q of es) if (q[3] === o.zn && Math.abs(q[0] - o.pos[0]) < 300 && Math.abs(q[1] - o.pos[2]) < 300) el += (el ? ',' : '') + q[2];
      if (sp || el) o.vol(hd + (sp ? ',"a":' + ps : '') + (el ? ',"e":[' + el + ']' : '') + '}')
    }
  },
  eq(c, m, w) { c.eq = m.d; if (m.look) c.look = m.look; w.all({ t: 'eq', p: c.p, d: m.d, look: m.look }, c) },
  pi(c, m) { c.send({ t: 'po', c: m.c, n: clock() }) },
  /* players whose movement this one already gets directly */
  dx(c, m) { c.dx = new Set(Array.isArray(m.l) ? m.l.slice(0, 32) : []) },
  away(c, m, w) { c.away = m.v ? 1 : 0; if (c.away) for (const e of [...w.ents.values()]) if (e.own === c.p && !e.pet) { let near = false; for (const o of w.cl.values()) if (o !== c && !o.lost && !o.away && o.pos && o.zn === e.zn && Math.hypot(o.pos[0] - e.x, o.pos[2] - e.z) < (e.r || 240)) near = true; if (near) w.rehome(e, c.p) } w.all({ t: 'away', p: c.p, v: c.away }, c) },
  /* shared state: last writer wins in server order, each write is numbered so a client can ask for what it missed */
  kv(c, m, w) { if (!Array.isArray(m.e)) return; const o = []; for (const q of m.e) if (Array.isArray(q) && typeof q[0] === 'string' && q[0].length < 80 && (c.own || q[0].slice(0, 2) !== 'x:')) { w.set(q[0], q[1]); o.push([q[0], q[1] === undefined ? null : q[1]]) } if (m.s) c.send({ t: 'ka', s: m.s, r: w.rev }); if (o.length) w.all({ t: 'kv', e: o, r: w.rev, p: c.p }, c) },
  /* exclusive: only the first claim succeeds. d allows a claim again once the new value exceeds the old one by d */
  cl(c, m, w) { const k = String(m.k), old = w.get(k); if (old !== null && !(num(m.d) && num(old) && num(m.v) && m.v >= old + m.d)) { c.send({ t: 'cr', s: m.s, ok: 0, v: old }); return } w.set(k, m.v); c.send({ t: 'cr', s: m.s, ok: 1, r: w.rev }); w.all({ t: 'kv', e: [[k, m.v]], r: w.rev, p: c.p, x: m.x }, c) },
  /* take one unit of a shared list entry, for example trader stock or eggs in a nest */
  dec(c, m, w) { const v = w.get(String(m.k)), n = Math.max(1, m.n | 0), q = v && (Array.isArray(v) ? v[m.i] : v); if (!q || !(q.q >= n)) { c.send({ t: 'cr', s: m.s, ok: 0, v }); return } q.q -= n; w.set(String(m.k), v); c.send({ t: 'cr', s: m.s, ok: 1, r: w.rev, v }); w.all({ t: 'kv', e: [[String(m.k), v]], r: w.rev, p: c.p }, c) },
  tun(c, m, w) { const l = m.c; if (!Array.isArray(l) || l.length > 8 || w.tun.length > 60000) return; w.tun.push(l); w.dirty = true; w.rev++; w.all({ t: 'tun', c: l, i: w.tun.length - 1, p: c.p, r: w.rev }) },
  lk(c, m, w) { const k = String(m.k), o = w.locks.get(k); if (o && o !== c.p && w.cl.has(o)) { c.send({ t: 'cr', s: m.s, ok: 0, by: w.cl.get(o).name }); return } w.locks.set(k, c.p); c.send({ t: 'cr', s: m.s, ok: 1, v: w.get(k) }) },
  ul(c, m, w) { if (w.locks.get(String(m.k)) === c.p) w.locks.delete(String(m.k)) },
  /* village stores: contributions add up instead of overwriting each other */
  ec(c, m, w) {
    const k = 'e:' + String(m.id).slice(0, 40), H0 = w.h; let e = w.get(k);
    if (!e) { if (!m.init || typeof m.init !== 'object') return; e = { t: H0 + 24, lv: 0, g: m.init.g || {}, p: m.init.p || {}, pj: {} } }
    else if (m.init) { c.send({ t: 'kv', e: [[k, e]], r: w.rev, p: 0 }); return }
    const now = H0 + 24, d = Math.min(200, now - e.t); if (d > .02) { for (const g in e.g) e.g[g] = Math.max(0, Math.min(130 + e.lv * 70, e.g[g] + (e.p[g] || 0) * (e.p[g] > 0 ? 1 + e.lv * .3 : 1) * d)); e.t = now }
    if (m.g) for (const g in m.g) if (num(m.g[g])) e.g[g] = Math.max(0, Math.min(400, (e.g[g] || 0) + m.g[g])); if (m.pj) for (const g in m.pj) if (num(m.pj[g])) e.pj[g] = (e.pj[g] || 0) + m.pj[g];
    if (m.need && Object.keys(m.need).every(g => (e.pj[g] || 0) >= m.need[g]) && m.lv === e.lv) { e.lv++; e.pj = {}; w.all({ t: 'x', n: 'grown', p: c.p, id: m.id, lv: e.lv }, c) }
    w.set(k, e); w.all({ t: 'kv', e: [[k, e]], r: w.rev, p: 0 })
  },
  /* creatures and people: each one is simulated by exactly one client, the server decides which */
  en(c, m, w) { const e = m.d; if (!e || !num(e.id) || Math.floor(e.id / 1e5) !== c.base || w.ents.has(e.id) || !num(e.x) || !num(e.z)) return; if (w.ents.size > 1200) return; e.own = c.p; w.ents.set(e.id, e); w.all({ t: 'en', d: e }, c) },
  eg(c, m, w) { const e = w.ents.get(m.id); if (!e || e.own !== c.p) return; if (m.k || e.pet) { w.ents.delete(m.id); w.all({ t: 'eg', id: m.id, k: m.k }) } else { const n = Date.now(); if (n - (e.bt || 0) > 4000) { e.bt = n; e.bn = 0 } if (++e.bn > 3) { w.ents.delete(m.id); w.all({ t: 'eg', id: m.id }) } else w.rehome(e, c.p) } },   // passed around too often: nobody can use it
  et(c, m, w) { const e = w.ents.get(m.id); if (!e || e.own === c.p) return; const o = w.cl.get(e.own); if (e.pet || e.lk && o && !o.lost && !m.f) { c.send({ t: 'ed', id: m.id }); return } e.own = c.p; e.lk = 0; w.all(eoMsg(e)) },
  ev(c, m, w) { const e = w.ents.get(m.id), o = w.cl.get(m.p); if (!e || e.own !== c.p || e.pet || !o || o.lost || o.away) return; e.own = o.p; e.lk = 0; w.all(eoMsg(e)) },
  el(c, m, w) { const e = w.ents.get(m.id); if (e && e.own === c.p) { e.lk = m.v ? 1 : 0; for (const o of w.cl.values()) if (o !== c) o.send({ t: 'el', id: m.id, v: e.lk }) } },
  eu(c, m, w) { const e = w.ents.get(m.id); if (!e || e.own !== c.p || !m.d || typeof m.d !== 'object') return; for (const k in m.d) if (k !== 'id' && k !== 'own') e[k] = m.d[k]; w.all({ t: 'eu', id: m.id, d: m.d }, c) },
  /* one-off events: hits, spells, sounds, lightning, emotes. to = one player, r = only within r metres of x,z */
  x(c, m, w) { m.p = c.p;
    /* players can hurt each other only where the world allows it, close by, and with a plausible blow */
    if (m.n === 'pv') { const o = w.cl.get(m.to), n = Date.now(); if (!w.pvp || !o || o === c || o.lost || !num(m.d) || m.d < 0 || o.zn !== c.zn || !c.pos || !o.pos || Math.hypot(o.pos[0] - c.pos[0], o.pos[2] - c.pos[2]) > 150) return; if (n - (c.pvT || 0) > 1000) { c.pvT = n; c.pvN = 0 } if (++c.pvN > 40) return; m.d = Math.min(400, m.d) }
    /* a player was defeated by another: everyone reads it in the chat */
    if (m.n === 'pk') { const o = w.cl.get(m.by), n = Date.now(); if (!w.pvp || !o || o === c || n - (c.pkT || 0) < 3000) return; c.pkT = n; w.say({ p: 0, name: 'World', m: o.name + ' defeated ' + c.name }); o.send({ t: 'x', n: 'pd', p: c.p }); return }
    const s = JSON.stringify(m); if (m.to) { const o = w.cl.get(m.to); if (o) o.raw(s); return } for (const o of w.cl.values()) { if (o === c || o.lost) continue; if (m.r && num(m.x) && num(m.z) && (!o.pos || o.zn !== c.zn || Math.hypot(o.pos[0] - m.x, o.pos[2] - m.z) > m.r)) continue; o.raw(s) } },
  chat(c, m, w) { const s = clean(m.m, 240), n = Date.now(); if (!s) return; c.chatT = c.chatT.filter(t => n - t < 10000); if (c.chatT.length >= 8) { c.send({ t: 'note', m: 'You are sending messages too quickly. Wait a few seconds.' }); return } c.chatT.push(n); w.say({ p: c.p, name: c.name, m: s, a: c.acc || undefined }) },
  rtc(c, m, w) { const o = w.cl.get(m.to); if (o && !o.lost && !A.blocked(o.acc, c.acc) && !A.blocked(c.acc, o.acc)) o.send({ t: 'rtc', p: c.p, d: m.d, ip: c.ws && c.ws.near || undefined }) },   // a blocked voice never gets a direct line, and the server does not pass it on
  vo(c, m, w) { c.vo = m.v | 0; w.all({ t: 'vo', p: c.p, v: c.vo }, c) },
  me(c, m, w) { if (!m.d || typeof m.d !== 'object') return; const r = w.people[c.tok]; if (!r) return; r.data = m.d; r.seen = Date.now(); w.jp.add(c.tok); if (m.s) c.send({ t: 'ka', s: m.s, r: w.rev }) },
  sleep(c, m, w) { if (m.v) w.sleep.add(c.p); else w.sleep.delete(c.p); w.trySleep() },
  bye(c, m, w) { c.bye = 1; w.drop(c, 'left'); c.ws.close(1000) },
  host(c, m, w) {
    const main = c.tok === w.hostTok, h = w.host(); if (!main && c !== h) { c.send({ t: 'note', m: 'Only the host can do that.' }); return }
    if (m.op === 'kick') { const o = w.cl.get(m.p); if (!o || o === c || o.tok === w.hostTok) return; w.people[o.tok].ban = main ? 1 : 0; w.jp.add(o.tok); delete w.inv[o.tok]; w.hd = true; const s = o.ws; if (s) { fail(s, 'kicked', 'The host removed you from this world.'); s.cl = null } w.drop(o, 'removed by the host') }
    else if (m.op === 'cfg') { if (num(m.vr)) w.vr = Math.max(10, Math.min(200, m.vr)); if (num(m.max)) w.max = Math.max(2, w.live(), Math.min(16, m.max | 0)); if (m.priv !== undefined) w.priv = !!m.priv; if (num(m.sr)) w.sr = rate(m.sr); w.hd = true; news(w); w.all({ t: 'cfg', vr: w.vr, max: w.max, priv: w.priv, sr: w.sr }) }
    else if ((m.op === 'close' || m.op === 'delete') && main) shut(w, m.op === 'delete' ? 'The host deleted this world.' : 'The host closed this world. Progress is saved.', m.op === 'delete')
  }
};
function shut(w, msg, del) { w.closed = !del; const ac = [...w.cl.values()].map(c => c.acc).filter(Boolean); for (const c of [...w.cl.values()]) { clearTimeout(c.lostT); if (c.ws) { fail(c.ws, 'closed', msg); c.ws.cl = null } w.cl.delete(c.p) } w.ents.clear(); w.locks.clear(); if (del) { w.gone = true; worlds.delete(w.id); S.forget(w.id) } else w.save(); log('World ' + (del ? 'deleted' : 'closed') + ': "' + w.name + '"'); for (const a of ac) A.around(a) }
/* the address of a player on this network. Browsers hide it from each other, which would stop direct lines on a hotspot */
const nearby = q => { if (!q || q.headers['cf-connecting-ip'] || q.headers['x-forwarded-for']) return ''; const a = String(q.socket.remoteAddress || '').replace('::ffff:', ''); return /^127\.|^::1/.test(a) ? lanIPs()[0] || '' : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(a) ? a : '' };
function onSocket(ws, q) {
  ws.near = nearby(q);
  ws.alive = true; ws.on('pong', () => ws.alive = true); ws.on('error', () => { });
  const t0 = setTimeout(() => { if (!ws.cl && !ws.lob) fail(ws, 'timeout', 'The connection opened but no world was chosen.') }, 15000);
  ws.on('message', (d, bin) => {
    ws.alive = true; const c = ws.cl;
    if (bin) { // relayed voice: only to players within hearing distance
      if (!c || !c.pos || d.length > 4096 || d.length < 3) return; const w = c.w, b = Buffer.allocUnsafe(d.length + 1); b[0] = c.p; d.copy(b, 1); for (const o of w.cl.values()) if (o !== c && !o.lost && o.pos && o.zn === c.zn && o.ws && o.ws.readyState === 1 && o.ws.bufferedAmount < VOL && (o.vx === undefined || !o.vx.has(c.p)) && !A.blocked(o.acc, c.acc) && Math.hypot(o.pos[0] - c.pos[0], o.pos[1] - c.pos[1], o.pos[2] - c.pos[2]) < w.vr * 1.1) o.ws.send(b); return
    }
    let m; try { m = JSON.parse(d) } catch (e) { return } if (!m || typeof m !== 'object') return;
    try {
      if (ws.lob) return A.msg(ws, m); if (m.t === 'lobby') { if (!c) { clearTimeout(t0); A.join(ws, m) } return }
      if (m.t === 'hello') { if (!c) { clearTimeout(t0); join(ws, m) } return }
      if (!c || c.ws !== ws) return; if (m.t === 'vx') { c.vx = new Set(Array.isArray(m.l) ? m.l : []); return }   // players already heard directly over WebRTC
      const f = Object.prototype.hasOwnProperty.call(H, m.t) && H[m.t]; if (f) f(c, m, c.w)
    } catch (e) { log('Message error', m.t, e.message) }
  });
  ws.on('close', () => { clearTimeout(t0); if (ws.lob) { A.left(ws); return } const c = ws.cl; if (!c || c.ws !== ws || c.bye) return; const w = c.w; if (w.cl.get(c.p) !== c) return; c.lost = 1; c.ws = null; w.release(c.p, false); w.all({ t: 'lost', p: c.p }); w.trySleepIf(); if (c.acc) A.around(c.acc); log(c.name + ' lost the connection, waiting ' + GRACE / 1000 + ' s for a return'); c.lostT = setTimeout(() => w.drop(c, 'connection lost'), GRACE) })
}

/* ---------- web server ---------- */
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/three.min.js': ['three.min.js', 'text/javascript; charset=utf-8'] }, cache = {};
function sendFile(q, r, u) {
  const F = FILES[u], f = path.join(ROOT, F[0]); fs.stat(f, (e, st) => {
    if (e) { r.writeHead(404); r.end('Missing file: ' + F[0]); return } const tag = '"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"', H0 = { 'content-type': F[1], etag: tag, 'cache-control': 'no-cache' }; if (q.headers['if-none-match'] === tag) { r.writeHead(304, H0); r.end(); return }
    const go = c => { const gz = /\bgzip\b/.test(q.headers['accept-encoding'] || ''); if (gz) H0['content-encoding'] = 'gzip'; H0['content-length'] = (gz ? c.z : c.b).length; r.writeHead(200, H0); r.end(q.method === 'HEAD' ? undefined : gz ? c.z : c.b) };
    if (cache[u] && cache[u].tag === tag) return go(cache[u]); fs.readFile(f, (e2, b) => { if (e2) { r.writeHead(500); r.end(); return } zlib.gzip(b, { level: 6 }, (e3, z) => { cache[u] = { tag, b, z: z || b }; go(cache[u]) }) })
  })
}
const listing = () => [...worlds.values()].filter(w => !w.closed).map(w => w.info()).sort((a, b) => b.players - a.players || a.name.localeCompare(b.name));
/* behind the tunnel or Railway's proxy every visitor seems to come from the same place, so the proxy names the real address */
const from = q => { const a = String(q.socket.remoteAddress || '').replace('::ffff:', ''); if (HOSTED && q.headers['x-real-ip']) return q.headers['x-real-ip']; return ONLINE && /^(127\.|::1)/.test(a) && q.headers['cf-connecting-ip'] || a };
const info = () => ({ app: 'tenth-song', v: PROTO, sid: SRV_ID, srv: S.meta('server'), name: SRV_NAME, mode: ONLINE || HOSTED ? 'online' : 'lan', url: status.url, ready: !!status.ready, tunnel: status.tunnel, https: status.https, lan: lanIPs().map(a => 'http://' + a + ':' + PORT), port: PORT });
function onReq(q, r) {
  const u = q.url.split('?')[0]; const J = (o, s = 200) => { const b = JSON.stringify(o); r.writeHead(s, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true' }); r.end(b) };
  if (q.method === 'OPTIONS') return J({});
  if (FILES[u]) return sendFile(q, r, u);
  if (u === '/api/info') return J(info());
  if (u === '/api/worlds') return J({ info: info(), worlds: listing() });
  if (u === '/api/mine' && q.method === 'POST') return body(q, b => { const t = A.who(b.tok).key; J({ out: t ? undefined : 1, worlds: [...worlds.values()].filter(w => t && w.hostTok === t).map(w => Object.assign(w.info(), { code: w.code })), in: [...worlds.values()].filter(w => t && (w.people[t] && !w.people[t].ban || w.inv[t])).map(w => w.id) }) });
  if (u === '/api/acc' && q.method === 'POST') return body(q, b => { b.ip = from(q); A.api(b).then(o => J(o)).catch(e => { log('Account error:', e.message); J({ err: 'srv', msg: 'The server could not do that: ' + e.message }) }) });
  if (u === '/api/lan') { lanList(/[?&]scan=1/.test(q.url)).then(l => J({ servers: l })); return }
  if (u === '/api/create' && q.method === 'POST') return body(q, b => { const o = createWorld(b); J(o, o.err ? 400 : 200) });
  if (u === '/favicon.ico') { r.writeHead(204); r.end(); return }
  r.writeHead(404, { 'content-type': 'text/plain' }); r.end('Not found')
}
function body(q, f) { let s = '', n = 0; q.on('data', d => { n += d.length; if (n > 65536) q.destroy(); else s += d }); q.on('end', () => { let b = {}; try { b = JSON.parse(s) || {} } catch (e) { } f(b) }) }

/* ---------- LAN discovery: a UDP beacon, plus an address scan for networks that block broadcasts ---------- */
const peers = new Map; let udp = null, scanAt = 0, scanP = null;
function getJSON(url, ms) { return new Promise(ok => { const q = http.get(url, { timeout: ms }, r => { let s = ''; r.on('data', d => { s += d; if (s.length > 2e5) q.destroy() }); r.on('end', () => { try { ok(JSON.parse(s)) } catch (e) { ok(null) } }) }); q.on('timeout', () => q.destroy()); q.on('error', () => ok(null)) }) }
function beacon() {
  if (opt('no-discovery', false)) return; udp = dgram.createSocket({ type: 'udp4', reuseAddr: true }); udp.on('error', e => { log('LAN discovery is off:', e.message); try { udp.close() } catch (x) { } udp = null });
  udp.on('message', (b, a) => { try { const m = JSON.parse(b); if (m.app === 'tenth-song' && m.sid !== SRV_ID && num(m.port)) peers.set(m.sid, { url: 'http://' + a.address + ':' + m.port, name: clean(m.name, 32), at: Date.now() }) } catch (e) { } });
  udp.bind(UDP_PORT, () => { try { udp.setBroadcast(true) } catch (e) { } const m = Buffer.from(JSON.stringify({ app: 'tenth-song', sid: SRV_ID, name: SRV_NAME, port: PORT })), go = () => { if (!udp) return; const t = new Set(['255.255.255.255']); for (const a of lanIPs()) t.add(a.replace(/\.\d+$/, '.255')); for (const a of t) udp.send(m, UDP_PORT, a, () => { }) }; go(); setInterval(go, 2500).unref() })
}
function scan() { // ask every address of the local /24 networks
  if (scanP) return scanP; if (Date.now() - scanAt < 8000) return Promise.resolve(); scanAt = Date.now(); const mine = lanIPs(), l = []; for (const a of mine.slice(0, 3)) for (let i = 1; i < 255; i++) { const q = a.replace(/\.\d+$/, '.' + i); if (!mine.includes(q)) l.push(q) }
  const work = async () => { while (l.length) { const a = l.pop(), open = await new Promise(ok => { const s = net.connect({ host: a, port: PORT, timeout: 450 }); s.on('connect', () => { s.destroy(); ok(1) }); s.on('timeout', () => { s.destroy(); ok(0) }); s.on('error', () => ok(0)) }); if (!open) continue; const j = await getJSON('http://' + a + ':' + PORT + '/api/info', 900); if (j && j.app === 'tenth-song' && j.sid !== SRV_ID) peers.set(j.sid, { url: 'http://' + a + ':' + PORT, name: clean(j.name, 32), at: Date.now() }) } };
  return scanP = Promise.all(Array.from({ length: 64 }, work)).then(() => { scanP = null })
}
async function lanList(full) { if (full) await scan(); const o = []; for (const [k, p] of [...peers]) { if (Date.now() - p.at > 20000) { peers.delete(k); continue } o.push(getJSON(p.url + '/api/worlds', 1200).then(j => j && j.worlds ? { url: p.url, name: p.name, srv: j.info && j.info.srv, worlds: j.worlds } : null)) } return (await Promise.all(o)).filter(Boolean) }

/* ---------- a self-signed certificate, so phones on the LAN can use the microphone ----------
   Browsers only allow the microphone on https pages or on localhost. */
function selfSigned() {
  if (S.meta('lan-key')) return { key: S.meta('lan-key'), cert: S.meta('lan-cert') }; const keep = (key, cert) => { S.meta('lan-key', key); S.meta('lan-cert', cert); return { key, cert } };
  try { return keep(fs.readFileSync(path.join(OLD, 'lan-key.pem'), 'utf8'), fs.readFileSync(path.join(OLD, 'lan-cert.pem'), 'utf8')) } catch (e) { }
  const D = (t, ...c) => { const b = Buffer.concat(c.map(x => Buffer.isBuffer(x) ? x : Buffer.from(x))), l = b.length; return Buffer.concat([Buffer.from(l < 128 ? [t, l] : l < 256 ? [t, 0x81, l] : [t, 0x82, l >> 8, l & 255]), b]) }, OID = s => { const p = s.split('.').map(Number), o = [p[0] * 40 + p[1]]; for (const v of p.slice(2)) { const q = [v & 127]; let n = v >> 7; while (n) { q.unshift(n & 127 | 128); n >>= 7 } o.push(...q) } return D(6, Buffer.from(o)) };
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), alg = D(0x30, OID('1.2.840.10045.4.3.2')), nm = D(0x30, D(0x31, D(0x30, OID('2.5.4.3'), D(0x0c, 'The Tenth Song LAN')))), ut = d => D(0x17, d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'), ser = crypto.randomBytes(12); ser[0] = ser[0] & 0x7f | 1;
  const san = D(0x30, D(0x82, 'localhost'), ...['127.0.0.1', ...lanIPs()].map(a => D(0x87, Buffer.from(a.split('.').map(Number))))), ext = D(0xa3, D(0x30, D(0x30, OID('2.5.29.17'), D(4, san)), D(0x30, OID('2.5.29.19'), D(4, D(0x30)))));
  const tbs = D(0x30, D(0xa0, D(2, [2])), D(2, ser), alg, nm, D(0x30, ut(new Date(Date.now() - 864e5)), ut(new Date(Date.now() + 5 * 365 * 864e5))), nm, publicKey.export({ type: 'spki', format: 'der' }), ext), sig = crypto.sign('sha256', tbs, privateKey), crt = D(0x30, tbs, alg, D(3, [0], sig));
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }), cert = '-----BEGIN CERTIFICATE-----\n' + crt.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n'; return keep(key, cert)
}

/* ---------- public address through a Cloudflare Quick Tunnel ---------- */
/* Cloudflare hands out the address before the internet knows it, sometimes minutes earlier. Ask Cloudflare's own resolver (asking the
   phone's resolver too early would make it remember "no such address") and say when it really works. */
function reach(u, n) {
  if (stopping || status.url !== u) return; const h = u.slice(8), again = () => { if (n === 2) log('Cloudflare is still publishing the address. This can take several minutes. You can already play here.'); setTimeout(() => reach(u, n + 1), n < 6 ? 5000 : 12000) };
  const get = (o, f) => { const q = https.get(Object.assign({ timeout: 8000 }, o), r => { let b = ''; r.on('data', d => b += d); r.on('end', () => f(r.statusCode, b)) }); q.on('timeout', () => q.destroy()); q.on('error', () => f(0, '')) };
  get({ host: 'cloudflare-dns.com', path: '/dns-query?name=' + h + '&type=A', headers: { accept: 'application/dns-json' } }, (c, b) => { let ip = null; try { ip = (JSON.parse(b).Answer || []).map(a => a.data).find(d => /^\d+\.\d+\.\d+\.\d+$/.test(d)) } catch (e) { } if (!ip) return again(); get({ host: ip, servername: h, path: '/api/info', headers: { host: h } }, (c2, b2) => { if (c2 !== 200 || !b2.includes(SRV_ID)) return again(); if (status.url !== u) return; status.ready = true; log('The public address works now. Share it: ' + u) }) })
}
let tun = null, stopping = false, tries = 0;
function tunnel() {
  if (stopping) return; status.tunnel = 'starting'; status.url = null; const bin = process.env.CLOUDFLARED || 'cloudflared', cf = path.join(os.tmpdir(), 'tenth-song-cloudflared.yml'); fs.writeFileSync(cf, '');
  tun = spawn(bin, ['tunnel', '--config', cf, '--no-autoupdate', '--url', 'http://localhost:' + PORT], { stdio: ['ignore', 'pipe', 'pipe'] }); let last = '', buf = '';
  const rd = b => { const s = String(b); for (const l of s.split('\n')) if (/ERR|error|failed/i.test(l)) last = l.slice(0, 200); buf = (buf + s).slice(-6000); const m = (buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?![a-z0-9.-])/g) || []).filter(u => !u.includes('//api.')); if (m.length && !status.url) { status.url = m[0]; status.ready = false; log('Public address: ' + m[0]); banner(); reach(m[0], 0) } if (/Registered tunnel connection/.test(buf) && status.tunnel !== 'connected') { const n = status.tunnel !== 'connected'; status.tunnel = 'connected'; tries = 0; if (n) log('Tunnel connected to Cloudflare') } }; tun.stdout.on('data', rd); tun.stderr.on('data', rd);
  tun.on('error', e => { tun = null; status.tunnel = 'missing'; if (e.code === 'ENOENT') { log('cloudflared is not installed. In Termux run:  pkg install cloudflared'); log('The LAN server keeps running without a public address.') } else log('Tunnel error:', e.message) });
  tun.on('exit', c => { if (stopping || status.tunnel === 'missing') return; tun = null; status.tunnel = 'down'; status.url = null; status.ready = false; const s = Math.min(60, 5 * 2 ** tries++); log('The tunnel stopped (code ' + c + ').' + (last ? ' Last message: ' + last : '')); log('Trying again in ' + s + ' s. The new public address will be different.'); setTimeout(tunnel, s * 1000) })
}

/* ---------- start ---------- */
const web = http.createServer(onReq); web.keepAliveTimeout = 65000; let sec = null;
const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: { threshold: 8192, serverNoContextTakeover: true, clientNoContextTakeover: true } }), upg = (q, s, h) => { if (q.url.split('?')[0] !== '/ws') { s.destroy(); return } s.setNoDelay(true); wss.handleUpgrade(q, s, h, onSocket) }; web.on('upgrade', upg);
try { sec = https.createServer(selfSigned(), onReq); sec.on('upgrade', upg); sec.on('tlsClientError', () => { }); status.https = true } catch (e) { log('https is off:', e.message) }
/* http and https share one port: the first byte tells them apart */
const door = net.createServer(s => { s.on('error', () => { }); s.setNoDelay(true); const la = (s.localAddress || '').replace('::ffff:', ''); if (/^\d+\.\d+\.\d+\.\d+$/.test(la) && !la.startsWith('127.') && !la.startsWith('169.254.')) extraIPs.add(la); s.once('data', b => { s.pause(); const h = b[0] === 22 && sec ? sec : web; s.unshift(b); h.emit('connection', s); process.nextTick(() => s.resume()) }) });
function banner() {
  const L = lanIPs(), l = ['', '  THE TENTH SONG  multiplayer server', '  ' + '-'.repeat(52), '  Status          running, ' + worlds.size + ' saved world' + (worlds.size === 1 ? '' : 's'), '  Saved in        ' + S.file, '  This phone      http://localhost:' + PORT];
  if (L.length) { l.push('  Same Wi-Fi      ' + L.map(a => 'http://' + a + ':' + PORT).join('\n                  ')); if (status.https) l.push('  With voice      https://' + L[0] + ':' + PORT + '   (accept the warning once)') } else l.push('  Same Wi-Fi      no network found. Join Wi-Fi or turn on the hotspot.');
  if (ONLINE) { l.push('  Public address  ' + (status.url ? status.url + (status.ready ? '' : '   (Cloudflare is still publishing it)') : status.tunnel + '…')); l.push('  Quick Tunnels are for development and testing: no uptime promise,'); l.push('  and the address changes every time the tunnel starts.') } l.push('  ' + '-'.repeat(52), '  Keep this window open. Stop the server with Ctrl+C.', ''); console.log(l.join('\n'))
}
door.on('error', e => { console.error(e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is already in use. The server may already be running in another Termux window.\nUse another port with:  node server.js --port ' + (PORT + 1) : 'Could not start: ' + e.message); process.exit(1) });
if (!RESET) door.listen(HOSTED ? { port: PORT, host: '0.0.0.0' } : { port: PORT }, () => { setTimeout(banner, 300); beacon(); if (ONLINE) tunnel() });
let lt = Date.now(); setInterval(() => { const n = Date.now(), dt = Math.min(5, (n - lt) / 1000); lt = n; for (const w of worlds.values()) w.tick(dt) }, 250);
setInterval(() => { for (const w of worlds.values()) if (w.dirty) { w.hd = true; w.dirty = false } }, 12000);
setInterval(flush, 300); setInterval(() => { try { S.alive() } catch (e) { } }, 10000);
/* a second copy of the whole file, in case the first one is ever damaged */
if (!RESET) { setTimeout(() => { if (Date.now() - (+S.meta('backup') || 0) > 12 * 36e5) S.backup() }, 20000).unref(); setInterval(() => S.backup(), 6 * 36e5).unref() }
setInterval(() => { for (const s of wss.clients) { if (!s.alive) { s.terminate(); continue } s.alive = false; try { s.ping() } catch (e) { } } }, 7000);
function stop() { if (stopping) return; stopping = true; if (RESET) process.exit(0); console.log('\nSaving worlds and stopping…'); for (const w of worlds.values()) { for (const c of w.cl.values()) if (c.ws) { fail(c.ws, 'stopped', 'The host stopped the server. The world is saved.'); c.ws.cl = null } w.hd = true } if (flush()) { try { S.alive(1) } catch (e) { } } if (tun) tun.kill(); setTimeout(() => { S.close(); process.exit(0) }, 300) }
process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop); process.on('uncaughtException', e => log('Unexpected error:', e.stack || e));
