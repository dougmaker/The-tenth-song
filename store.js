'use strict';
/* The Tenth Song: storage. Everything the server keeps lives in one SQLite file, tenth-song.db, next to server.js:
   worlds and everything built in them, the characters of all players, accounts, friends and private messages.
   SQLite is part of Node.js itself (22.13 and newer), so there is nothing to install. */
const fs = require('fs'), path = require('path');
const warn = process.emitWarning; process.emitWarning = function (w, ...a) { if (/SQLite/i.test(String(w && w.message || w))) return; return warn.call(process, w, ...a) };
let sq; try { sq = require('node:sqlite') } catch (e) {
  console.error('\nThis server keeps its worlds in SQLite, which needs Node.js 22.13 or newer. This is Node.js ' + process.versions.node + '.\nIn Termux run this once, with internet:\n  pkg update && pkg upgrade\nYour saved worlds are untouched.\n'); process.exit(1)
}
const VERSION = 1, SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS worlds(id TEXT PRIMARY KEY, head TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, saved INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS world_state(w TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY(w, k)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS world_tunnels(w TEXT NOT NULL, i INTEGER NOT NULL, v TEXT NOT NULL, PRIMARY KEY(w, i)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS characters(w TEXT NOT NULL, who TEXT NOT NULL, name TEXT, ban INTEGER NOT NULL DEFAULT 0, seen INTEGER, data TEXT, PRIMARY KEY(w, who)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, low TEXT NOT NULL UNIQUE, salt BLOB NOT NULL, pass BLOB NOT NULL, rec TEXT, created INTEGER NOT NULL, seen INTEGER NOT NULL, hide INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(h TEXT PRIMARY KEY, acc INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created INTEGER NOT NULL, seen INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS friends(a INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, b INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, st TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(a, b)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, a INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, b INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, at INTEGER NOT NULL, m TEXT NOT NULL, inv TEXT, seen INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS msg_pair ON messages(a, b, id);
CREATE INDEX IF NOT EXISTS msg_new ON messages(b, seen);
CREATE INDEX IF NOT EXISTS ses_acc ON sessions(acc);`;

module.exports = function store(dir, old, log) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'tenth-song.db'), bak = path.join(dir, 'tenth-song-backup.db'); let db;
  /* the fast journal needs shared memory, which some Android storage does not offer (the folder of the SD card, for example). Then the
     file is opened for this program alone, and as a last resort with the classic journal, which works everywhere */
  const HOW = ['PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;', 'PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;', 'PRAGMA journal_mode=TRUNCATE; PRAGMA synchronous=NORMAL;'], bad = e => /damaged|malformed|not a database|corrupt/i.test(e.message);
  const open = (i = +process.env.TENTH_SONG_JOURNAL || 0) => { try { db = new sq.DatabaseSync(file, { timeout: 4000 }); db.exec(HOW[i] + ' PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID; COMMIT;') } catch (e) { try { db.close() } catch (x) { } if (bad(e) || i >= HOW.length - 1) throw e; return open(i + 1) } const q = db.prepare('PRAGMA quick_check(1)').get(); if (Object.values(q)[0] !== 'ok') throw new Error('damaged: ' + Object.values(q)[0]) };
  try { open() } catch (e) {
    /* a damaged file is set aside, never overwritten, and the last good copy takes its place */
    if (!bad(e)) { console.error('\nThe worlds cannot be opened: ' + e.message + '\nFile: ' + file + '\nIs the server already running in another window, or is the storage full or write-protected?\n'); process.exit(1) }
    try { db.close() } catch (x) { } const d = path.join(dir, 'tenth-song-damaged-' + Date.now() + '.db'); fs.renameSync(file, d); for (const s of ['-wal', '-shm']) fs.rmSync(file + s, { force: true });
    log('The database was damaged. It was set aside as ' + path.basename(d)); if (fs.existsSync(bak)) { fs.copyFileSync(bak, file); log('The backup from ' + fs.statSync(bak).mtime.toLocaleString() + ' is in use now.') } open()
  }
  const uv = db.prepare('PRAGMA user_version').get().user_version; if (uv > VERSION) { console.error('This database was written by a newer version of the server. Update the server files.'); process.exit(1) }
  db.exec(SCHEMA); db.exec('PRAGMA user_version=' + VERSION); try { fs.chmodSync(file, 0o600) } catch (e) { }
  const cache = new Map, P = s => { let q = cache.get(s); if (!q) cache.set(s, q = db.prepare(s)); return q };
  const S = {
    file, bak, get db() { return db }, one: (s, ...a) => P(s).get(...a), all: (s, ...a) => P(s).all(...a), run: (s, ...a) => P(s).run(...a),
    /* everything inside happens completely or not at all */
    tx(f) { if (S.in) return f(); S.in = 1; db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r } catch (e) { try { db.exec('ROLLBACK') } catch (x) { } throw e } finally { S.in = 0 } },
    meta(k, v) { if (v === undefined) { const r = S.one('SELECT v FROM meta WHERE k=?', k); return r ? r.v : null } S.run('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)) },
    head(id, o) { S.run('INSERT INTO worlds(id,head,rev,saved) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET head=excluded.head,rev=excluded.rev,saved=excluded.saved', id, JSON.stringify(o), o.rev || 1, Date.now()) },
    rev(id, r) { S.run('UPDATE worlds SET rev=? WHERE id=?', r, id) },
    state(id, k, v) { if (v === null || v === undefined) S.run('DELETE FROM world_state WHERE w=? AND k=?', id, k); else S.run('INSERT INTO world_state(w,k,v) VALUES(?,?,?) ON CONFLICT(w,k) DO UPDATE SET v=excluded.v', id, k, JSON.stringify(v)) },
    tunnel(id, i, v) { S.run('INSERT OR REPLACE INTO world_tunnels(w,i,v) VALUES(?,?,?)', id, i, JSON.stringify(v)) },
    person(id, who, p) { S.run('INSERT INTO characters(w,who,name,ban,seen,data) VALUES(?,?,?,?,?,?) ON CONFLICT(w,who) DO UPDATE SET name=excluded.name,ban=excluded.ban,seen=excluded.seen,data=excluded.data', id, who, p.name || 'Traveller', p.ban ? 1 : 0, p.seen || 0, p.data ? JSON.stringify(p.data) : null) },
    unperson(id, who) { S.run('DELETE FROM characters WHERE w=? AND who=?', id, who) },
    forget(id) { S.tx(() => { for (const t of ['world_state', 'world_tunnels', 'characters']) S.run('DELETE FROM ' + t + ' WHERE w=?', id); S.run('DELETE FROM worlds WHERE id=?', id) }) },
    /* a world as the plain object the World class is made from */
    load(id) {
      const r = S.one('SELECT head,rev FROM worlds WHERE id=?', id); if (!r) return null; const o = JSON.parse(r.head); o.id = id; o.rev = Math.max(o.rev || 1, r.rev) + 1; o.kv = S.all('SELECT k,v FROM world_state WHERE w=?', id).map(e => [e.k, { v: JSON.parse(e.v), r: o.rev }]); o.tun = S.all('SELECT v FROM world_tunnels WHERE w=? ORDER BY i', id).map(e => JSON.parse(e.v)); o.people = {};
      for (const p of S.all('SELECT * FROM characters WHERE w=?', id)) o.people[p.who] = { name: p.name, ban: p.ban, seen: p.seen, data: p.data ? JSON.parse(p.data) : undefined }; return o
    },
    ids: () => S.all('SELECT id FROM worlds').map(r => r.id),
    /* a copy that is complete even while people play */
    async backup() { if (!sq.backup) return; const t = bak + '.new'; try { fs.rmSync(t, { force: true }); await sq.backup(db, t); fs.renameSync(t, bak); S.meta('backup', Date.now()) } catch (e) { log('The backup copy could not be written:', e.message) } },
    close() { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close() } catch (e) { } }
  };
  /* worlds from before the database: one JSON file each, plus small journals of the last seconds. They move in as a whole, are read back
     and compared, and only then the old folder is renamed. Nothing is deleted. */
  S.importOld = split => {
    let l = []; try { l = fs.readdirSync(old).filter(f => /^W[A-Z0-9]{6}\.json$/.test(f)) } catch (e) { return 0 } let n = 0, bad = 0; const done = [];
    for (const f of l) {
      const id = f.slice(0, -5); if (S.one('SELECT 1 FROM worlds WHERE id=?', id)) { done.push(f); continue }
      try {
        const o = JSON.parse(fs.readFileSync(path.join(old, f), 'utf8')), kv = new Map((o.kv || []).map(e => [e[0], e[1] && typeof e[1] === 'object' && 'v' in e[1] ? e[1].v : e[1]])), tun = o.tun || [], people = o.people || {}, js = fs.readdirSync(old).map(g => new RegExp('^' + id + '\\.(\\d+)\\.log$').exec(g)).filter(Boolean).sort((a, b) => a[1] - b[1]);
        for (const g of js) for (const t of fs.readFileSync(path.join(old, g[0]), 'utf8').split('\n')) { if (!t) continue; let e; try { e = JSON.parse(t) } catch (x) { continue } if (e[0] === '$t') { if (e[1] === tun.length) tun.push(e[2]) } else if (e[0] === '$p') (people[e[1]] || (people[e[1]] = { name: 'Traveller' })).data = e[2]; else kv.set(e[0], e[1]) }
        for (const [k, v] of kv) if (v === null || v === undefined || k[0] === '~') kv.delete(k); o.id = id; o.kv = []; o.tun = tun; o.people = people;
        S.tx(() => {
          S.head(id, split(o)); for (const [k, v] of kv) S.state(id, k, v); tun.forEach((t, i) => S.tunnel(id, i, t)); for (const w in people) S.person(id, w, people[w]);
          const b = S.load(id); if (b.kv.length !== kv.size || b.tun.length !== tun.length || Object.keys(b.people).length !== Object.keys(people).length || b.kv.some(e => JSON.stringify(e[1].v) !== JSON.stringify(kv.get(e[0])))) throw new Error('the copy does not match')
        }); n++; done.push(f); for (const g of js) done.push(g[0])
      } catch (e) { bad++; log('The old world file ' + f + ' could not be read and stays where it is: ' + e.message) }
    }
    if (done.length) { const to = path.join(old, 'before-sqlite'); fs.mkdirSync(to, { recursive: true }); for (const f of done) try { fs.renameSync(path.join(old, f), path.join(to, f)) } catch (e) { } if (n) log(n + ' world' + (n === 1 ? '' : 's') + ' moved into tenth-song.db. The old files are kept in ' + path.relative(dir, to)) } return n
  };
  /* two servers on the same file would overwrite each other's worlds, so the first one keeps a sign of life here */
  S.busy = () => { const [p, t] = String(S.meta('running') || '').split(' ').map(Number); if (!p || p === process.pid || Date.now() - t > 40000) return 0; try { process.kill(p, 0); return p } catch (e) { return 0 } };
  S.alive = off => S.meta('running', off ? '' : process.pid + ' ' + Date.now());
  if (!S.meta('server')) S.meta('server', require('crypto').randomBytes(9).toString('hex'));
  return S
};
