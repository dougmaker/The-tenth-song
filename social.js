'use strict';
/* The Tenth Song: accounts, friends and private messages. An account belongs to one server, that is to the phone that hosts it. Passwords
   arrive already hashed by the page, are hashed again here with scrypt and a random salt, and are never written anywhere in plain form. */
const crypto = require('crypto');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
/* the same calculation the page makes, for the reset command */
const pre = (name, pw) => { let h = sha('tenth-song|' + name.toLowerCase() + '|' + pw); for (let i = 0; i < 1500; i++) h = sha(h + '|' + i); return h };
const AB = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', rnd = n => { let s = ''; for (const b of crypto.randomBytes(n)) s += AB[b % AB.length]; return s };
const scrypt = (p, s) => new Promise((ok, no) => crypto.scrypt(p, s, 32, { N: 16384, r: 8, p: 1 }, (e, k) => e ? no(e) : ok(k)));
const HALF = 180 * 864e5;
module.exports = function social(S, X) { // X: hash, clean, worlds, log
  const live = new Map, tries = new Map, blk = new Map, A = {}; // live: account -> open pages, blk: account -> who it blocked
  for (const r of S.all("SELECT a,b FROM friends WHERE st='block'")) blk.has(r.a) ? blk.get(r.a).add(r.b) : blk.set(r.a, new Set([r.b]));
  const nm = n => X.clean(String(n === undefined || n === null ? '' : n).normalize('NFC'), 20);
  const err = (code, msg) => ({ err: code, msg }), acc = id => S.one('SELECT * FROM accounts WHERE id=?', id), byName = n => S.one('SELECT * FROM accounts WHERE low=?', nm(n).toLowerCase());
  const limit = (k, n, ms) => { const t = Date.now(), l = (tries.get(k) || []).filter(x => t - x < ms); if (l.length >= n) { tries.set(k, l); return false } l.push(t); tries.set(k, l); if (tries.size > 5000) tries.clear(); return true };
  const recNorm = r => String(r || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), okPw = p => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p);
  /* who holds this key: a signed-in account ("a12"), or a guest known only by the key of the browser */
  A.who = tok => { tok = String(tok || ''); if (!tok.startsWith('ses')) return { key: X.hash(tok), acc: 0 }; const s = S.one('SELECT * FROM sessions WHERE h=?', sha(tok)); if (!s) return { key: null, acc: 0 }; const n = Date.now(); if (n - s.seen > HALF) { A.end(tok); return { key: null, acc: 0 } } if (n - s.seen > 36e5) S.run('UPDATE sessions SET seen=? WHERE h=?', n, s.h); return { key: 'a' + s.acc, acc: s.acc, h: s.h } };
  A.name = id => { const a = acc(id); return a ? a.name : null }; A.taken = n => !!byName(n);
  A.end = tok => { const h = sha(String(tok)); S.run('DELETE FROM sessions WHERE h=?', h) };
  const session = id => { const t = 'ses' + crypto.randomBytes(24).toString('hex'), h = sha(t), n = Date.now(); S.run('INSERT INTO sessions(h,acc,created,seen) VALUES(?,?,?,?)', h, id, n, n); S.run('UPDATE accounts SET seen=? WHERE id=?', n, id); return t };
  const endAll = (id, but) => { S.run('DELETE FROM sessions WHERE acc=? AND h<>?', id, but || ''); X.kick(id, but); for (const w of live.get(id) || []) if (w.lob.h !== but) { try { w.send(JSON.stringify({ t: 'bye' })); w.close(4000, 'signed out') } catch (e) { } } };
  /* what this browser did as a guest moves into the account, unless the account already has a character in that world */
  const claim = (tok, id) => { tok = String(tok || ''); if (tok.length < 16 || tok.startsWith('ses')) return 0; const th = X.hash(tok), k = 'a' + id; let n = 0; S.tx(() => { for (const w of X.worlds.values()) { let ch = 0; const p = w.people[th], on = [...w.cl.values()].filter(c => c.tok === th); if (p && !p.ban && !w.people[k] && !on.some(c => !c.lost)) { for (const c of on) w.drop(c, 'left'); w.people[k] = p; delete w.people[th]; S.unperson(w.id, th); S.person(w.id, k, p); n++; ch = 1 } if (w.hostTok === th) { w.hostTok = k; ch = 1 } if (ch) S.head(w.id, w.headO()) } }); return n };

  const O = {
    async signup(b) {
      const name = nm(b.name); if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.'’-]{0,18}[\p{L}\p{M}\p{N}]$/u.test(name)) return err('name', 'A name has 2 to 20 letters or numbers. Spaces, dots, hyphens and underscores are fine in between.');
      if (/^(world|guest|server|host|traveller)$/i.test(name) || /\(guest\)/i.test(name)) return err('name', 'That name is reserved. Choose another one.'); if (!okPw(b.pw)) return err('pw', 'Choose a password with at least 8 characters.');
      if (byName(name)) return err('taken', 'Somebody on this server already has that name. Choose another one, or sign in.'); if (!limit('new:' + b.ip, 12, 36e5)) return err('slow', 'Too many new accounts from this connection. Try again in an hour.');
      const salt = crypto.randomBytes(16), pass = await scrypt(b.pw, salt), rec = rnd(4) + '-' + rnd(4) + '-' + rnd(4), n = Date.now(); if (byName(name)) return err('taken', 'Somebody on this server already has that name.');
      const id = Number(S.run('INSERT INTO accounts(name,low,salt,pass,rec,created,seen) VALUES(?,?,?,?,?,?,?)', name, name.toLowerCase(), salt, pass, sha(recNorm(rec)), n, n).lastInsertRowid), moved = claim(b.tok, id); X.log('New account: ' + name); return { ok: 1, id, name, ses: session(id), rec, moved }
    },
    async login(b) { const k = 'in:' + b.ip + ':' + nm(b.name).toLowerCase(); if (!limit(k, 8, 3e5) || !limit('ip:' + b.ip, 60, 3e5)) return err('slow', 'Too many attempts. Wait five minutes and try again.'); const a = byName(b.name), h = await scrypt(okPw(b.pw) ? b.pw : 'x', a ? a.salt : Buffer.alloc(16)); if (!a || !crypto.timingSafeEqual(h, Buffer.from(a.pass))) return err('login', 'The name or the password is wrong.'); tries.delete(k); return { ok: 1, id: a.id, name: a.name, ses: session(a.id), moved: claim(b.tok, a.id) } },
    async recover(b) { if (!limit('rec:' + b.ip, 8, 9e5)) return err('slow', 'Too many attempts. Wait fifteen minutes and try again.'); const a = byName(b.name); if (!a || !a.rec || a.rec !== sha(recNorm(b.rec))) return err('rec', 'The name and the recovery code do not belong together.'); if (!okPw(b.pw)) return err('pw', 'Choose a password with at least 8 characters.'); const salt = crypto.randomBytes(16), rec = rnd(4) + '-' + rnd(4) + '-' + rnd(4); S.run('UPDATE accounts SET salt=?,pass=?,rec=? WHERE id=?', salt, await scrypt(b.pw, salt), sha(recNorm(rec)), a.id); endAll(a.id); return { ok: 1, id: a.id, name: a.name, ses: session(a.id), rec, moved: claim(b.tok, a.id) } },
    /* a character made in another browser, or before there were accounts */
    claim(b, a) { if (!limit('claim:' + a.id, 20, 9e5)) return err('slow', 'Too many attempts. Wait fifteen minutes and try again.'); const t = String(b.tok || '').trim(); if (t.length < 16 || t.startsWith('ses')) return err('key', 'A player key has at least 16 letters and numbers.'); const n = claim(t, a.id); return n ? { ok: 1, moved: n } : err('none', 'No character that could move here belongs to that key. If this account already has a character in the same world, that one stays.') },
    me(b, a) { return { ok: 1, id: a.id, name: a.name, created: a.created, hide: a.hide, worlds: [...X.worlds.values()].filter(w => w.people['a' + a.id]).length, friends: S.one("SELECT count(*) n FROM friends WHERE a=? AND st='friend'", a.id).n } },
    logout(b) { const h = sha(String(b.ses)); A.end(b.ses); for (const l of live.values()) for (const w of l) if (w.lob.h === h) w.close(1000); return { ok: 1 } },
    logoutall(b, a) { endAll(a.id, sha(String(b.ses))); return { ok: 1 } },
    async passwd(b, a) { if (!limit('pw:' + a.id, 8, 3e5)) return err('slow', 'Too many attempts. Wait five minutes and try again.'); if (!crypto.timingSafeEqual(await scrypt(okPw(b.old) ? b.old : 'x', a.salt), Buffer.from(a.pass))) return err('login', 'The current password is wrong.'); if (!okPw(b.pw)) return err('pw', 'Choose a password with at least 8 characters.'); const salt = crypto.randomBytes(16); S.run('UPDATE accounts SET salt=?,pass=? WHERE id=?', salt, await scrypt(b.pw, salt), a.id); endAll(a.id, sha(String(b.ses))); return { ok: 1 } },
    async newrec(b, a) { if (!limit('pw:' + a.id, 8, 3e5)) return err('slow', 'Too many attempts. Wait five minutes and try again.'); if (!crypto.timingSafeEqual(await scrypt(okPw(b.old) ? b.old : 'x', a.salt), Buffer.from(a.pass))) return err('login', 'The password is wrong.'); const rec = rnd(4) + '-' + rnd(4) + '-' + rnd(4); S.run('UPDATE accounts SET rec=? WHERE id=?', sha(recNorm(rec)), a.id); return { ok: 1, rec } },
    hide(b, a) { S.run('UPDATE accounts SET hide=? WHERE id=?', b.v ? 1 : 0, a.id); A.around(a.id); return { ok: 1 } },
    async del(b, a) { if (!limit('pw:' + a.id, 8, 3e5)) return err('slow', 'Too many attempts. Wait five minutes and try again.'); if (!crypto.timingSafeEqual(await scrypt(okPw(b.old) ? b.old : 'x', a.salt), Buffer.from(a.pass))) return err('login', 'The password is wrong.'); const k = 'a' + a.id, fr = S.all('SELECT b FROM friends WHERE a=?', a.id).map(r => r.b);
      for (const w of X.worlds.values()) if ([...w.cl.values()].some(c => c.tok === k && !c.lost)) return err('play', 'You are still playing in "' + w.name + '". Leave that world first.');
      S.tx(() => { for (const w of X.worlds.values()) { if (w.people[k]) { delete w.people[k]; S.unperson(w.id, k) } if (w.hostTok === k) { w.hostTok = 'gone' + a.id; S.head(w.id, w.headO()) } } S.run('DELETE FROM accounts WHERE id=?', a.id) }); endAll(a.id); for (const f of fr) A.push(f); X.log('Account deleted: ' + a.name); return { ok: 1 } }
  };
  A.api = async b => { const f = Object.prototype.hasOwnProperty.call(O, b.op) && O[b.op]; if (!f) return err('op', 'Unknown request.'); if (['signup', 'login', 'recover', 'logout'].includes(b.op)) return f(b); const w = A.who(b.ses), a = w.acc && acc(w.acc); if (!a) return err('session', 'You were signed out. Sign in again.'); return f(b, a) };

  /* ---------- friends ---------- */
  const rel = (a, b) => { const r = S.one('SELECT st FROM friends WHERE a=? AND b=?', a, b); return r ? r.st : null }, put = (a, b, st) => S.run('INSERT INTO friends(a,b,st,at) VALUES(?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET st=excluded.st,at=excluded.at', a, b, st, Date.now()), cut = (a, b) => S.run('DELETE FROM friends WHERE a=? AND b=?', a, b);
  A.blocked = (a, b) => !!(a && b && blk.has(a) && blk.get(a).has(b)); A.friends = (a, b) => rel(a, b) === 'friend';
  const inWorld = id => { for (const w of X.worlds.values()) for (const c of w.cl.values()) if (c.acc === id && !c.lost) return w; return null };
  A.online = id => (live.get(id) && live.get(id).size > 0) || !!inWorld(id);
  A.list = id => {
    const un = {}; for (const r of S.all('SELECT a,count(*) n FROM messages WHERE b=? AND seen=0 GROUP BY a', id)) un[r.a] = r.n; const last = {}; for (const r of S.all('SELECT o,max(id) i FROM (SELECT b o,id FROM messages WHERE a=? UNION ALL SELECT a o,id FROM messages WHERE b=?) GROUP BY o', id, id)) last[r.o] = r.i;
    return S.all('SELECT f.b id,f.st st,a.name n,a.seen seen,a.hide hide FROM friends f JOIN accounts a ON a.id=f.b WHERE f.a=?', id).map(r => { const o = { id: r.id, n: r.n, st: r.st }; if (r.st === 'friend') { const on = !r.hide && A.online(r.id), w = on && inWorld(r.id); o.on = on ? 1 : 0; if (!on && !r.hide) o.seen = r.seen; if (w) o.w = !w.closed && (!w.priv || w.people['a' + id] || w.inv['a' + id]) ? { id: w.id, n: w.name, p: w.live(), max: w.max } : { priv: 1 }; if (un[r.id]) o.un = un[r.id]; o.last = last[r.id] || 0 } return o })
  };
  const to = (id, m) => { const s = JSON.stringify(m); for (const w of live.get(id) || []) if (w.readyState === 1) w.send(s) };
  A.push = id => { if (live.has(id)) to(id, { t: 'fr', l: A.list(id) }) };
  /* tell the friends of an account that something about it changed; many changes at once count as one */
  const wait = new Set; A.around = id => { if (!id || wait.has(id)) return; wait.add(id); setTimeout(() => { wait.delete(id); for (const r of S.all("SELECT b FROM friends WHERE a=? AND st='friend'", id)) A.push(r.b) }, 250) };
  const L = {
    fadd(w, me, m) { const o = m.id ? acc(+m.id) : byName(m.n); if (!limit('add:' + me, 30, 36e5)) return 'You sent many requests. Try again later.'; if (!o) return 'No account on this server has that name.'; if (o.id === me) return 'That is you.'; const mine = rel(me, o.id), his = rel(o.id, me); if (mine === 'friend') return 'You are already friends.'; if (mine === 'out') return 'Your request is still waiting for an answer.'; if (S.one('SELECT count(*) n FROM friends WHERE a=?', me).n >= 200) return 'Your list is full.';
      if (his === 'out' || mine === 'in') return L.pair(w, me, o.id); if (his !== 'block') S.tx(() => { put(me, o.id, 'out'); put(o.id, me, 'in') }); else put(me, o.id, 'out'); A.push(me); if (his !== 'block') { A.push(o.id); to(o.id, { t: 'fnew', id: me, n: A.name(me) }) } w.note('Request sent to ' + o.name + '.', 1) },
    fok(w, me, m) { const o = +m.id; if (rel(me, o) !== 'in') return 'That request is gone.'; L.pair(w, me, o) },
    pair(w, me, o) { S.tx(() => { put(me, o, 'friend'); put(o, me, 'friend') }); A.push(me); A.push(o); to(o, { t: 'fyes', id: me, n: A.name(me) }) },
    /* decline, withdraw or remove: all of them end the connection on both sides */
    fdel(w, me, m) { const o = +m.id, r = rel(me, o); if (!r || r === 'block') return; S.tx(() => { cut(me, o); if (rel(o, me) !== 'block') cut(o, me) }); A.push(me); A.push(o) },
    fblk(w, me, m) { const o = m.id ? +m.id : 0; if (!o || o === me || !acc(o)) return; S.tx(() => { put(me, o, 'block'); if (rel(o, me) !== 'block') cut(o, me) }); blk.has(me) ? blk.get(me).add(o) : blk.set(me, new Set([o])); A.push(me); A.push(o) },
    funb(w, me, m) { if (rel(me, +m.id) === 'block') { cut(me, +m.id); blk.get(me).delete(+m.id); A.push(me) } },
    dm(w, me, m) { const o = +m.to, s = String(m.m || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500); if (!s) return; if (!A.friends(me, o)) return 'You can only write to friends.'; if (!limit('dm:' + me, 12, 1e4)) return 'You are sending messages too quickly. Wait a few seconds.'; A.send(me, o, s) },
    /* an invitation opens a private world for that friend */
    inv(w, me, m) { const o = +m.to, W = inWorld(me); if (!A.friends(me, o)) return 'You can only invite friends.'; if (!W) return 'Enter a world first.'; if (!limit('dm:' + me, 12, 1e4)) return 'You are sending messages too quickly. Wait a few seconds.'; W.inv['a' + o] = Date.now(); W.hd = true; A.send(me, o, 'Come and play in "' + W.name + '".', { id: W.id, n: W.name }); A.push(o) },
    hist(w, me, m) { const o = +m.with, l = S.all('SELECT id,a,at,m,inv,seen FROM messages WHERE ((a=? AND b=?) OR (a=? AND b=?)) AND id<? ORDER BY id DESC LIMIT 40', me, o, o, me, +m.before || 9e15).reverse(); w.send(JSON.stringify({ t: 'hist', with: o, before: +m.before || 0, l: l.map(r => ({ id: r.id, a: r.a, at: r.at, m: r.m, inv: r.inv ? JSON.parse(r.inv) : undefined, s: r.a === me ? r.seen : undefined })), more: l.length === 40 ? 1 : 0 })) },
    read(w, me, m) { const r = S.run('UPDATE messages SET seen=1 WHERE a=? AND b=? AND seen=0', +m.with, me); if (r.changes) { A.push(me); to(+m.with, { t: 'seen', by: me }) } }
  };
  A.send = (a, b, s, inv) => { const at = Date.now(), id = Number(S.run('INSERT INTO messages(a,b,at,m,inv) VALUES(?,?,?,?,?)', a, b, at, s, inv ? JSON.stringify(inv) : null).lastInsertRowid), m = { t: 'dm', id, a, b, n: A.name(a), at, m: s, inv }; to(a, m); to(b, m); if (id % 50 === 0) S.run('DELETE FROM messages WHERE ((a=? AND b=?) OR (a=? AND b=?)) AND id<=(SELECT id FROM messages WHERE (a=? AND b=?) OR (a=? AND b=?) ORDER BY id DESC LIMIT 1 OFFSET 1000)', a, b, b, a, a, b, b, a) };
  /* a page that is signed in keeps one line open for news, in the menu and in any world */
  A.join = (ws, m) => { const w = A.who(m.tok); if (!w.acc) { try { ws.send(JSON.stringify({ t: 'bye' })); ws.close(4000, 'session') } catch (e) { } return } const id = w.acc; ws.lob = { id, h: w.h }; ws.note = (s, ok) => ws.send(JSON.stringify({ t: 'fnote', m: s, ok })); if (!live.has(id)) live.set(id, new Set); live.get(id).add(ws); S.run('UPDATE accounts SET seen=? WHERE id=?', Date.now(), id); ws.send(JSON.stringify({ t: 'lob', id, n: A.name(id) })); ws.send(JSON.stringify({ t: 'fr', l: A.list(id) })); A.around(id) };
  A.left = ws => { const id = ws.lob.id, l = live.get(id); if (l) { l.delete(ws); if (!l.size) live.delete(id) } try { S.run('UPDATE accounts SET seen=? WHERE id=?', Date.now(), id) } catch (e) { } A.around(id) };
  A.msg = (ws, m) => { const id = ws.lob.id, f = Object.prototype.hasOwnProperty.call(L, m.t) && L[m.t]; if (!f || m.t === 'pair') return; const e = f(ws, id, m); if (typeof e === 'string') ws.note(e) };
  A.reset = async name => { const a = byName(name); if (!a) return null; const p = rnd(4).toLowerCase() + rnd(5).toLowerCase(), salt = crypto.randomBytes(16); S.run('UPDATE accounts SET salt=?,pass=? WHERE id=?', salt, await scrypt(pre(a.name, p), salt), a.id); S.run('DELETE FROM sessions WHERE acc=?', a.id); return { name: a.name, pw: p } };
  return A
};
