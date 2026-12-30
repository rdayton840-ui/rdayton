// Lab 13: Monster Breakout, online server. Needs only Node.js 18 or newer, nothing to install.
//   node server.js
// It hosts the game and runs the lobbies: 20 people in each, and a new lobby opens when one is full.
// Settings (environment variables): PORT, OWNER_KEY, DATA_DIR
//   CONTACT   the email shown on the /privacy page
//   PUBLIC=0  only people with the invite link can play (FRIENDS_KEY)    VOICE=1  turn on live voice chat
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = +process.env.PORT || 8013, DATA = process.env.DATA_DIR || __dirname;
const MAX_ROOM = 20, MAX_PEOPLE = 400, MAX_PER_ADDRESS = 100, MAX_MSG = 8192, MAX_BUFFER = 1 << 20;

const load = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return d; } };
const store = (f, v) => { try { fs.writeFileSync(path.join(DATA, f), JSON.stringify(v, null, 1), { mode: 0o600 }); } catch (e) { console.log('Could not save ' + f + ': ' + e.message); } };
const rnd = n => crypto.randomBytes(n).toString('hex');
const keys = load('keys.json', {});
if (!keys.friends) keys.friends = rnd(6);
if (!keys.owner) keys.owner = rnd(16);
store('keys.json', keys);
const FRIENDS = process.env.FRIENDS_KEY || keys.friends, OWNER = process.env.OWNER_KEY || keys.owner;
const same = (a, b) => { const h = s => crypto.createHash('sha256').update(String(s)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
let roles = load('roles.json', {});
const PUBLIC = process.env.PUBLIC !== '0', VOICE = process.env.VOICE === '1' || !PUBLIC;
// rude names turn into "Player"
const RUDE = /f+u+c+k|sh[i1]+t|c+u+n+t|n[i1]+gg|b[i1]+tch|wh[o0]re|sl[u]+t|p[o0]rn|r[a4]p[ei3]|h[i1]tler|n[a4]z[i1]|f[a4]gg|p[e3]n[i1]s|v[a4]g[i1]n|d[i1]ckh|ret[a4]rd/i;
const tidy = d => { if (PUBLIC && typeof d.n === 'string' && RUDE.test(d.n.replace(/[^a-z0-9]/gi, ''))) d.n = 'Player'; return d; };

// ───────── what the Meta store needs ─────────
const NAME = 'Lab 13: Monster Breakout', CONTACT = String(process.env.CONTACT || '').replace(/[<>&"]/g, '');
const file = (f, type) => { try { return [type, fs.readFileSync(path.join(__dirname, f))]; } catch (e) { return null; } };
const extra = {
  '/manifest.webmanifest': () => ['application/manifest+json', JSON.stringify({ id: '/', name: NAME, short_name: 'Lab 13', description: 'Swing by your arms, dig ore, dodge monsters and play tennis with friends.', start_url: '/?vr=1', scope: '/', display: 'standalone', orientation: 'landscape', background_color: '#0b0a0d', theme_color: '#0b0a0d', icons: [192, 512].map(n => ({ src: '/icon-' + n + '.png', sizes: n + 'x' + n, type: 'image/png', purpose: 'any' })) })],
  '/icon-192.png': () => file('icon-192.png', 'image/png'), '/icon-512.png': () => file('icon-512.png', 'image/png'),
  '/.well-known/assetlinks.json': () => file('assetlinks.json', 'application/json'),
  '/privacy': () => ['text/html; charset=utf-8', `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Privacy: ${NAME}</title><body style="background:#0b0a0d;color:#f1ece2;font:18px/1.6 system-ui;max-width:42rem;margin:auto;padding:32px 20px"><h1>Privacy policy</h1><p>This covers ${NAME}.</p>
<h2>What the game uses</h2><ul><li><b>Your nickname</b>, if you type one. Other players in your lobby see it.</li><li><b>Your robot's position, head and hand movements, looks and quick messages</b>. They are passed live to players in your lobby so they can see you. They are not saved.</li><li><b>A random player number</b> made on your device. It keeps your place in the lobby and any staff or VIP role. It is not linked to your Meta account.</li><li><b>Your internet address</b>, only while you are connected, to stop people overloading the game.</li>${VOICE ? '<li><b>Your voice</b>, only while you have the microphone on. It is passed live to players near you and is not recorded.</li>' : ''}</ul>
<p>Your progress, bolts and settings are saved only on your own device.</p><h2>What we don't do</h2><p>We don't sell data, show adverts or use tracking.</p>
<h2>Deleting your data</h2><p>Remove the app or clear its site data, and your progress and player number are gone from your device. To have a role removed from the server, contact us.</p><h2>Contact</h2><p>${CONTACT || 'Use the support contact on the store page.'}</p></body></html>`],
};

const page = () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), i = html.indexOf('<script');
  return html.slice(0, i) + '<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon-192.png">' + (VOICE ? '' : '<script>window.LAB13_NOVOICE=1</script>') + '<script>(' + client.toString() + ')();</script>\n' + html.slice(i);
};
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(c => c.length === 2));
const isOwner = req => same(cookies(req).lab13o || '', OWNER);
const allowed = req => PUBLIC || isOwner(req) || same(cookies(req).lab13f || '', FRIENDS);

const server = http.createServer((req, res) => {
  let u; try { u = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  const H = { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', ...(PUBLIC ? {} : { 'X-Robots-Tag': 'noindex' }), 'Cache-Control': 'no-store' };
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, H); return res.end(); }
  if (u.pathname === '/health') { res.writeHead(200, H); return res.end('ok'); }
  if (extra[u.pathname]) { const x = extra[u.pathname](); if (!x) { res.writeHead(404, H); return res.end('Not found'); } H['Content-Type'] = x[0]; res.writeHead(200, H); return res.end(x[1]); }
  if (u.pathname !== '/') { res.writeHead(404, H); return res.end('Not found'); }
  const k = u.searchParams.get('key'), o = u.searchParams.get('owner');
  if (k || o) {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '', opt = '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000' + secure, set = [];
    if (o && same(o, OWNER)) set.push('lab13o=' + OWNER + opt);
    if (k && same(k, FRIENDS)) set.push('lab13f=' + FRIENDS + opt);
    if (set.length) H['Set-Cookie'] = set;
    H.Location = '/'; res.writeHead(302, H); return res.end();
  }
  H['Content-Type'] = 'text/html; charset=utf-8';
  if (!allowed(req)) { res.writeHead(403, H); return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Lab 13</title><body style="background:#0b0a0d;color:#f1ece2;font:18px system-ui;padding:40px"><h1>This game is private</h1><p>Open it with the invite link from the person who runs it.</p>'); }
  res.writeHead(200, H); res.end(page());
});

// ───────── WebSocket ─────────
const people = new Set(), rooms = new Map(), addr = new Map();
function frame(s) { const b = Buffer.from(s), n = b.length, h = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const q = Buffer.alloc(10); q[0] = 0x81; q[1] = 127; q.writeBigUInt64BE(BigInt(n), 2); return q; })(); return Buffer.concat([h, b]); }
const raw = (c, f) => { if (c.dead) return; if (c.s.writableLength > MAX_BUFFER) return drop(c); c.s.write(f); };
const send = (c, m) => raw(c, frame(JSON.stringify(m)));
function drop(c) { if (c.dead) return; c.dead = true; people.delete(c); const n = (addr.get(c.ip) || 1) - 1; n ? addr.set(c.ip, n) : addr.delete(c.ip); for (const r of [...c.rooms]) leave(c, r); c.s.destroy(); }
function leave(c, name) { const r = rooms.get(name); c.rooms.delete(name); if (!r || !r.in.delete(c)) return; r.left.add(c.peer); r.new.delete(c); if (!r.in.size) rooms.delete(name); }

server.on('upgrade', (req, s) => {
  const bad = m => { s.end('HTTP/1.1 ' + m + '\r\nConnection: close\r\n\r\n'); };
  const key = req.headers['sec-websocket-key'], origin = req.headers.origin;
  let host = ''; try { host = new URL(origin).host; } catch (e) {}
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') return bad('400 Bad Request');
  if (host !== req.headers.host || !allowed(req)) return bad('403 Forbidden');
  const ip = String(req.headers['x-forwarded-for'] || s.remoteAddress).split(',').pop().trim();
  if (people.size >= MAX_PEOPLE || (addr.get(ip) || 0) >= MAX_PER_ADDRESS) return bad('503 Service Unavailable');
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  s.setNoDelay(true); addr.set(ip, (addr.get(ip) || 0) + 1);
  const c = { s, ip, peer: rnd(8), id: null, owner: isOwner(req), rooms: new Set(), buf: Buffer.alloc(0), part: null, alive: true, msgs: 0, voice: 0, dead: false };
  people.add(c); s.on('error', () => drop(c)); s.on('close', () => drop(c)); s.on('end', () => drop(c));
  s.on('data', d => {
    c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
    while (!c.dead && c.buf.length >= 2) {
      const b = c.buf, fin = b[0] & 128, op = b[0] & 15; let n = b[1] & 127, i = 2;
      if (!(b[1] & 128) || b[0] & 112) return drop(c);
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); i = 4; } else if (n === 127) return drop(c);
      if (n > MAX_MSG) return drop(c);
      if (b.length < i + 4 + n) return;
      const mask = b.subarray(i, i + 4), p = Buffer.from(b.subarray(i + 4, i + 4 + n)); for (let k = 0; k < n; k++) p[k] ^= mask[k & 3];
      c.buf = b.subarray(i + 4 + n);
      if (op === 8) return drop(c);
      if (op === 9) { c.s.write(Buffer.concat([Buffer.from([0x8a, Math.min(n, 125)]), p.subarray(0, 125)])); continue; }
      if (op === 10) { c.alive = true; continue; }
      if (op === 1 || op === 0) { c.part = op === 1 ? p : Buffer.concat([c.part || Buffer.alloc(0), p]); if (c.part.length > MAX_MSG) return drop(c); if (fin) { const t = c.part.toString('utf8'); c.part = null; try { hear(c, JSON.parse(t)); } catch (e) {} } } else return drop(c);
    }
  });
});

const okRoom = n => typeof n === 'string' && /^[a-z0-9][a-z0-9_.-]{0,47}$/.test(n);
function hear(c, m) {
  if (!m || typeof m !== 'object' || ++c.msgs > 60) return;
  if (m.t === 'hi' && !c.id) {
    if (typeof m.tok !== 'string' || !/^[a-f0-9]{32}$/.test(m.tok)) return drop(c);
    c.id = 'u' + crypto.createHash('sha256').update(m.tok).digest('hex').slice(0, 20);
    return send(c, { t: 'me', id: c.id, peer: c.peer, owner: c.owner, roles });
  }
  if (!c.id) return;
  if (m.t === 'join' && okRoom(m.r)) {
    if (c.rooms.size >= 3 && !c.rooms.has(m.r)) return send(c, { t: 'in', r: m.r, no: 1 });
    let r = rooms.get(m.r); if (!r) rooms.set(m.r, r = { in: new Map(), new: new Set(), left: new Set() });
    // one extra is let in for a moment: the game sees the lobby is full and moves on to the next one
    if (!r.in.has(c) && r.in.size > MAX_ROOM) return send(c, { t: 'in', r: m.r, no: 1 });
    if (!r.in.has(c)) r.in.set(c, {}); r.new.add(c); c.rooms.add(m.r);
    return send(c, { t: 'in', r: m.r, p: [...r.in].filter(([q]) => q !== c).map(([q, d]) => [q.peer, q.id, d]) });
  }
  const r = okRoom(m.r) && rooms.get(m.r);
  if (m.t === 'leave' && okRoom(m.r)) return leave(c, m.r);
  if (r && r.in.has(c) && m.d && typeof m.d === 'object') {
    if (m.t === 'p') { r.in.set(c, tidy(m.d)); r.new.add(c); }
    if (VOICE && m.t === 'e' && m.k === 'voice' && ++c.voice <= 8) { const f = frame(JSON.stringify({ t: 'e', r: m.r, k: 'voice', peer: c.peer, by: c.id, d: m.d })); for (const q of r.in.keys()) if (q !== c) raw(q, f); }
  }
  // only the owner can hand out staff, VIP and mods
  if (m.t === 'role' && c.owner && typeof m.id === 'string' && /^u[a-f0-9]{20}$/.test(m.id) && m.v && typeof m.v === 'object') {
    roles[m.id] = { owner: m.id === c.id && !!m.v.owner, staff: !!m.v.staff, vip: !!m.v.vip, pet: !!m.v.pet, mods: Array.isArray(m.v.mods) ? m.v.mods.slice(0, 20).map(x => String(x).slice(0, 20)) : [], nick: String(m.v.nick || '').slice(0, 12) };
    store('roles.json', roles); const f = frame(JSON.stringify({ t: 'roles', roles })); for (const q of people) raw(q, f);
  }
}
// everybody's moves go out together, about 16 times a second
setInterval(() => { for (const [n, r] of rooms) { if (!r.new.size && !r.left.size) continue; const f = frame(JSON.stringify({ t: 'u', r: n, c: [...r.new].map(q => [q.peer, q.id, r.in.get(q)]), x: [...r.left] })); r.new.clear(); r.left.clear(); for (const q of r.in.keys()) raw(q, f); } }, 60);
setInterval(() => { for (const c of people) { c.msgs = 0; c.voice = 0; } }, 1000);
setInterval(() => { for (const c of [...people]) { if (!c.alive) { drop(c); continue; } c.alive = false; c.s.write(Buffer.from([0x89, 0])); } }, 20000);

// ───────── this part runs in the player's browser, before the game ─────────
function client() {
  let tok = ''; try { tok = localStorage.getItem('lab13tok') || ''; } catch (e) {}
  if (!/^[a-f0-9]{32}$/.test(tok)) { tok = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); try { localStorage.setItem('lab13tok', tok); } catch (e) {} }
  let ws = null, me = null, wait = 500, ready, roles = {}; const first = new Promise(f => ready = f), rooms = new Map(), subs = new Set();
  const out = m => { if (ws && ws.readyState === 1 && me) ws.send(JSON.stringify(m)); };
  const tellRoles = () => subs.forEach(f => f({ docs: Object.entries(roles).map(([id, v]) => ({ id, data: () => v })), metadata: { fromCache: false } }));
  const peer = (p, by, d) => ({ peer: p, by, isMe: me && by === me.id, sameTab: false, kind: 'viewer', guest: false, presence: d || {}, updatedAt: Date.now() });
  function open() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/');
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hi', tok }));
    ws.onclose = () => { me = null; rooms.forEach(r => { r.P.clear(); r.snap(); }); setTimeout(open, wait); wait = Math.min(wait * 2, 10000); };
    ws.onmessage = e => {
      const m = JSON.parse(e.data), r = m.r && rooms.get(m.r);
      if (m.t === 'me') { me = m; wait = 500; roles = m.roles || {}; ready(); tellRoles(); rooms.forEach((_, n) => out({ t: 'join', r: n })); }
      if (m.t === 'roles') { roles = m.roles; tellRoles(); }
      if (!r) return;
      if (m.t === 'in') { if (m.no) { r.full = true; } else { r.P.clear(); m.p.forEach(q => r.P.set(q[0], peer(...q))); out({ t: 'p', r: m.r, d: r.mine }); } r.snap(); r.go(); }
      if (m.t === 'u') { m.c.forEach(q => { if (q[0] !== me.peer) r.P.set(q[0], peer(...q)); }); m.x.forEach(p => r.P.delete(p)); r.snap(); }
      if (m.t === 'e') (r.on.get(m.k) || []).forEach(f => f({ topic: m.k, peer: m.peer, by: m.by, isMe: false, sameTab: false, kind: 'viewer', guest: false, data: m.d }));
    };
  }
  function room(name) {
    if (rooms.has(name)) return rooms.get(name).api;
    const r = { P: new Map(), mine: {}, on: new Map(), list: [], full: false }; let go; const joined = new Promise(f => go = f); r.go = go;
    // a full lobby looks full, so the game tries the next one
    r.snap = () => { const L = [...r.P.values()]; if (me) L.push({ ...peer(me.peer, me.id, r.mine), isMe: true, sameTab: true }); while (r.full && L.length < 21) L.push(peer('full' + L.length, null, {})); r.list = L; };
    r.api = joined.then(() => ({ name, peers: () => r.list, connected: () => !!me,
      presence: async p => { const o = { ...r.mine }; for (const k in p) p[k] === null ? delete o[k] : o[k] = p[k]; r.mine = o; r.snap(); out({ t: 'p', r: name, d: o }); },
      emit: async (k, d) => out({ t: 'e', r: name, k, d }), on: (k, f) => { r.on.set(k, [...(r.on.get(k) || []), f]); return () => {}; },
      onPeers: () => () => {}, leave: async () => { rooms.delete(name); out({ t: 'leave', r: name }); } }));
    rooms.set(name, r); out({ t: 'join', r: name }); return r.api;
  }
  open();
  window.claude = { use: async n => {
    if (!['room', 'user', 'db'].includes(n)) return null;
    await first;
    if (n === 'room') return { join: async name => room(name) };
    if (n === 'user') return { isOwner: async () => !!(me && me.owner), id: async () => me && me.id };
    return { collection: () => ({ onSnapshot: f => { subs.add(f); setTimeout(tellRoles, 0); return () => subs.delete(f); } }), doc: p => ({ set: async v => out({ t: 'role', id: p.split('/')[1], v }) }) };
  } };
}

server.listen(PORT, () => {
  console.log('\nLab 13 is running on port ' + PORT + '. Put your website address in place of http://localhost:' + PORT + '\n');
  if (PUBLIC) console.log('Anyone can play at:              http://localhost:' + PORT + '/');
  else console.log('Invite link for friends:         http://localhost:' + PORT + '/?key=' + FRIENDS);
  console.log('Owner link (keep this secret):   http://localhost:' + PORT + '/?owner=' + OWNER + '\n');
});
