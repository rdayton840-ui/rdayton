// Lab 13: Monster Breakout, online server. Needs only Node.js 18 or newer, nothing to install.
//   node server.js
// It hosts the game and runs the lobbies: 20 people in each, and a new lobby opens when one is full.
// Settings (environment variables): PORT, OWNER_KEY, DATA_DIR
//   CONTACT   the email shown on the /privacy page
//   PUBLIC=0  only people with the invite link can play (FRIENDS_KEY)    VOICE=0  turn live voice chat off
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
const FRIENDS = process.env.FRIENDS_KEY || keys.friends, OWNER = (process.env.OWNER_KEY || '').trim() || keys.owner;
// phones add spaces and capitals, and boxes on websites add line breaks, so only letters and numbers count
const plain = t => String(t).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), PASS = crypto.createHash('sha256').update('lab13 owner ' + plain(OWNER)).digest('hex');
const ownerSet = !!plain(process.env.OWNER_KEY || ''), tries = new Map(); setInterval(() => tries.clear(), 6e5).unref();
const same = (a, b) => { const h = s => crypto.createHash('sha256').update(String(s)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
let roles = load('roles.json', {});
const PUBLIC = process.env.PUBLIC !== '0', VOICE = process.env.VOICE !== '0';
// ───────── reports and timeouts ─────────
// Five different people with a real reason in one day means two days without online play. One person only ever counts once,
// people on the same internet connection count as one, and you must have been in a lobby with somebody to report them.
const DAY = 864e5, NEED = 5, OUT = 2 * DAY, WHY = { mean: 'Being mean', cheat: 'Cheating', name: 'Bad name' };
let reports = load('reports.json', []); if (!Array.isArray(reports)) reports = [];
const outs = new Map(Object.entries(load('timeouts.json', {})).filter(([, t]) => t > Date.now())), lifted = new Set(), busyBy = new Map();
const isOut = id => { const t = outs.get(id); if (!t) return 0; if (t < Date.now()) { outs.delete(id); return 0; } return t; };
const seal = (id, t) => crypto.createHmac('sha256', PASS).update(id + '|' + t).digest('hex').slice(0, 32), noteFor = (id, t) => t + '.' + seal(id, t);
const keepOuts = () => store('timeouts.json', Object.fromEntries(outs));
const fresh = id => reports.filter(x => x.who === id && !x.used && Date.now() - Date.parse(x.at) < DAY);
function timeOut(id, t, why) { outs.set(id, t); keepOuts(); for (const q of [...people]) if (q.id === id && !q.owner) { send(q, { t: 'out', until: t, note: noteFor(id, t), why }); for (const n of [...q.rooms]) leave(q, n); } }
// ───────── the Goldmaw: everybody's gold together, counted fresh each day ─────────
// each device keeps a sealed note of the count, so it isn't lost when this server goes to sleep
const today = () => new Date().toISOString().slice(0, 10), FULL = 100; let gold = load('gold.json', { day: '', n: 0 });
const goldNow = () => { if (gold.day !== today()) gold = { day: today(), n: 0 }; return gold; };
const goldMsg = () => { const g = goldNow(); return { t: 'gold', day: g.day, n: g.n, note: g.day + '.' + g.n + '.' + seal('gold|' + g.day, g.n) }; };
const tellGold = () => { const f = frame(JSON.stringify(goldMsg())); for (const q of people) if (q.id) raw(q, f); };
function goldNote(v) { const [d, n, sig] = String(v || '').split('.'), g = goldNow(); if (sig && d === g.day && /^\d{1,3}$/.test(n) && +n <= FULL && +n > g.n && same(sig, seal('gold|' + d, +n))) { g.n = +n; store('gold.json', g); return true; } return false; }
setInterval(() => { if (gold.day && gold.day !== today()) { goldNow(); tellGold(); } }, 30000);
function report(c, m) {
  const now = Date.now(), q = [...people].find(q => q.peer === m.p); if (!q || q === c || !q.id || q.owner || q.id === c.id || !WHY[m.why] || isOut(c.id)) return;
  const since = Math.max(...[...c.rooms].filter(n => q.rooms.has(n)).map(n => Math.min(now - (c.since[n] || now), now - (q.since[n] || now))), -1); if (since < 20000) return;   // you have to have been together for a bit
  if (reports.some(x => x.who === q.id && (x.by === c.id || x.net === c.net))) return;   // the same person only counts once
  const b = busyBy.get(c.id) || []; busyBy.set(c.id, b.filter(t => now - t < DAY)); if (busyBy.get(c.id).push(now) > 6) return;   // somebody reporting everybody doesn't count
  const name = tidy({ n: String(m.n || '').replace(/[^\w \-.]/g, '').slice(0, 12) }).n;
  reports.push({ at: new Date(now).toISOString(), who: q.id, name, by: c.id, net: c.net, why: m.why }); reports = reports.slice(-1000);
  const L = fresh(q.id); console.log('REPORT: ' + name + ' (' + WHY[m.why] + '), ' + L.length + ' of ' + NEED + ' today');
  if (L.length >= NEED && !q.owner && !(roles[q.id] && roles[q.id].staff)) { L.forEach(x => x.used = 1); console.log('TIMEOUT for 2 days: ' + name + ' (' + q.id + ')'); timeOut(q.id, now + OUT); }
  store('reports.json', reports);
}
// ───────── what the hammers do. The server checks the hammer's owner every time, so nobody can fake one ─────────
let seen = { day: '', ids: new Set() };
const isStaff = c => c.owner || !!(roles[c.id] && roles[c.id].staff), clampV = v => Array.isArray(v) && v.length === 3 ? v.map(x => Math.max(-14, Math.min(14, +x || 0))) : null;
function stats(to) { if (seen.day !== today()) { seen = { day: today(), ids: new Set() }; for (const q of people) if (q.id) seen.ids.add(q.id); } const m = { t: 'stats', n: new Set([...people].filter(q => q.id).map(q => q.id)).size, d: seen.ids.size }; for (const q of to ? [to] : people) if (q.owner && q.id) { const k = m.n + '/' + m.d; if (to || q.st !== k) { q.st = k; send(q, m); } } }
setInterval(() => stats(), 4000).unref();
function hammer(c, m) {
  if (!c.owner || (c.ham = (c.ham || 0) + 1) > 24) return;
  if (m.k === 'unban') { const id = c.lastBan; if (!id) return send(c, { t: 'said', m: 'You haven’t banned anyone to undo' }); c.lastBan = null; if (outs.delete(id)) { lifted.add(id); keepOuts(); for (const q of people) if (q.id === id) send(q, { t: 'back' }); } return send(c, { t: 'said', m: 'They can play online again' }); }
  const q = [...people].find(q => q.peer === m.p); if (!q || q === c || !q.id || ![...c.rooms].some(n => q.rooms.has(n))) return;
  if (q.owner) return send(c, { t: 'said', m: 'That’s the owner! Hammers don’t work on them' });
  if (m.k === 'fling' || m.k === 'slam' && c.owner) { const v = clampV(m.v); if (v) send(q, { t: 'fling', v, o: m.k === 'slam' ? 1 : 0 }); return; }
  if (!c.owner && isStaff(q)) return send(c, { t: 'said', m: 'You can’t do that to other staff' });
  if (m.k === 'ban') { c.lastBan = q.id; lifted.delete(q.id); const t = Date.now() + (c.owner ? OUT : DAY); console.log('BAN by ' + (c.owner ? 'owner' : 'staff ' + c.id) + ': ' + q.id); timeOut(q.id, t, 'staff'); return send(c, { t: 'said', m: 'Banned for ' + (c.owner ? '2 days' : '1 day') + '. You can undo it in the mod menu' }); }
  if (m.k === 'kick') { q.kicked = q.kicked || {}; for (const n of [...q.rooms]) if (c.rooms.has(n)) { q.kicked[n] = Date.now() + 3e5; leave(q, n); } send(q, { t: 'kick' }); return send(c, { t: 'said', m: 'Kicked out of this lobby' }); }
}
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
  '/mods.js': () => file('mods.js', 'text/javascript; charset=utf-8'),
  '/privacy': () => ['text/html; charset=utf-8', `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Privacy: ${NAME}</title><body style="background:#0b0a0d;color:#f1ece2;font:18px/1.6 system-ui;max-width:42rem;margin:auto;padding:32px 20px"><h1>Privacy policy</h1><p>This covers ${NAME}.</p>
<h2>What the game uses</h2><ul><li><b>Your nickname</b>, if you type one. Other players in your lobby see it.</li><li><b>Your robot's position, head and hand movements, looks and quick messages</b>. They are passed live to players in your lobby so they can see you. They are not saved.</li><li><b>A random player number</b> made on your device. It keeps your place in the lobby and any staff or VIP role. It is not linked to your Meta account.</li><li><b>Your internet address</b>, only while you are connected, to stop people overloading the game.</li>${VOICE ? '<li><b>Your voice</b>, only while you have the microphone on. It is passed live to players in your lobby and is not recorded.</li>' : ''}<li><b>Hand and body movements</b>, if you allow hand or body tracking. They move your robot, are passed live to players in your lobby and are not saved.</li><li><b>Reports</b>. If you report somebody, the player number and nickname of that person, your player number, a scrambled code for your internet connection, the reason and the time are kept. Enough reports in a day mean a player can’t play online for 2 days, and a note of that is kept on their device.</li></ul>
<p>Your progress, bolts and settings are saved only on your own device.</p><p>The game runs on a Render server and loads one font from Google, so both can see your internet address.</p><h2>What we don't do</h2><p>We don't sell data, show adverts or use tracking.</p>
<h2>Deleting your data</h2><p>Remove the app or clear its site data, and your progress and player number are gone from your device. To have a role removed from the server, contact us.</p><h2>Contact</h2><p>${CONTACT || 'Use the support contact on the store page.'}</p></body></html>`],
};

const page = () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), i = html.indexOf('<script'), e = html.lastIndexOf('</body>');
  return html.slice(0, i) + '<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon-192.png">' + (VOICE ? '' : '<script>window.LAB13_NOVOICE=1</script>') + '<script>(' + client.toString() + ')();</script>\n' + (e < 0 || !fs.existsSync(path.join(__dirname, 'mods.js')) ? html.slice(i) : html.slice(i, e) + '<script src="/mods.js"></script>\n' + html.slice(e));
};
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(c => c.length === 2));
const isOwner = req => same(cookies(req).lab13o || '', PASS);
// Render sits behind Cloudflare, which gives the real address in its own header
const addrOf = req => String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
const cookieOpt = req => '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000' + (String(req.headers['x-forwarded-proto'] || '').startsWith('https') ? '; Secure' : '');
// type the secret once on each device: says plainly whether it worked
function ownerPage(req, res, H, typed) {
  const ip = addrOf(req), n = tries.get(ip) || 0; let yes = isOwner(req), msg = '';
  if (typed !== null) { if (n >= 15) msg = 'Too many tries. Wait 10 minutes, then try again.'; else if (plain(typed) && same(plain(typed), plain(OWNER))) { yes = true; H['Set-Cookie'] = 'lab13o=' + PASS + cookieOpt(req); } else { tries.set(ip, n + 1); msg = ownerSet ? 'That secret doesn’t match the OWNER_KEY in Render. You typed ' + plain(typed).length + ' letters and numbers.' : 'OWNER_KEY isn’t set in Render yet, so nobody can be the owner.'; } }
  H['Content-Type'] = 'text/html; charset=utf-8'; H['X-Robots-Tag'] = 'noindex'; res.writeHead(200, H);
  res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Lab 13 owner</title><style>body{background:#0b0a0d;color:#f1ece2;font:20px/1.5 system-ui;max-width:30rem;margin:auto;padding:40px 20px}input,button,a.b{font:inherit;display:block;box-sizing:border-box;width:100%;padding:14px;margin:12px 0;border-radius:10px;border:2px solid #77717a;background:#1c181f;color:#fff;text-align:center;text-decoration:none}button,a.b{background:#c4461c;border-color:#c4461c;font-weight:700}</style><body>' + (yes ? '<h1>You’re the owner</h1><p>This device will remember you.</p><a class="b" href="/">Play Lab 13</a>' : '<h1>Owner</h1>' + (msg ? '<p role="alert" style="color:#ffb45a">' + msg + '</p>' : '') + '<form method="post" action="/owner"><label for="k">Type your owner secret</label><input id="k" name="k" type="password" autocomplete="current-password" autocapitalize="off" required><button>I’m the owner</button></form>') + '</body></html>');
}
const allowed = req => PUBLIC || isOwner(req) || same(cookies(req).lab13f || '', FRIENDS);

const server = http.createServer((req, res) => {
  let u; try { u = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  const H = { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', ...(PUBLIC ? {} : { 'X-Robots-Tag': 'noindex' }), 'Cache-Control': 'no-store' };
  if (u.pathname === '/letback' && req.method === 'POST' && isOwner(req)) { let b = ''; req.on('data', x => { b += x; if (b.length > 500) req.destroy(); }); req.on('end', () => { const id = new URLSearchParams(b).get('id') || ''; if (outs.delete(id)) { lifted.add(id); keepOuts(); for (const q of people) if (q.id === id) send(q, { t: 'back' }); } H.Location = '/reports'; res.writeHead(303, H); res.end(); }); return; }
  if (u.pathname === '/owner' && req.method === 'POST') { const d = []; let n = 0; req.on('data', x => { n += x.length; if (n > 2000) req.destroy(); else d.push(x); }); req.on('end', () => ownerPage(req, res, H, new URLSearchParams(Buffer.concat(d).toString('utf8')).get('k') || '')); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, H); return res.end(); }
  if (u.pathname === '/health') { H['Access-Control-Allow-Origin'] = '*'; res.writeHead(200, H); return res.end('ok'); }
  if (extra[u.pathname]) { const x = extra[u.pathname](); if (!x) { res.writeHead(404, H); return res.end('Not found'); } H['Content-Type'] = x[0]; res.writeHead(200, H); return res.end(x[1]); }
  if (u.pathname === '/owner') return ownerPage(req, res, H, null);
  if (u.pathname === '/reports' && isOwner(req)) {
    const e = t => String(t).replace(/[<>&"']/g, ''), nm = id => { const x = [...reports].reverse().find(x => x.who === id); return x ? x.name : 'Player'; }, O = [...outs].filter(([id]) => isOut(id));
    H['Content-Type'] = 'text/html; charset=utf-8'; res.writeHead(200, H);
    return res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Reports</title><style>body{background:#0b0a0d;color:#f1ece2;font:18px/1.6 system-ui;padding:24px;max-width:44rem;margin:auto}button{font:inherit;padding:8px 14px;border-radius:8px;border:0;background:#c4461c;color:#fff}form{display:inline}</style><body><h1>Timeouts</h1>' + (O.length ? '<ul>' + O.map(([id, t]) => '<li><b>' + e(nm(id)) + '</b> until ' + new Date(t).toUTCString().slice(0, 22) + ' <form method="post" action="/letback"><input type="hidden" name="id" value="' + e(id) + '"><button>Let back in</button></form></li>').join('') + '</ul>' : '<p>Nobody is timed out.</p>') + '<h1>Reports</h1>' + (reports.length ? '<ul>' + [...reports].reverse().slice(0, 200).map(x => '<li><b>' + e(x.name || 'Player') + '</b>: ' + (WHY[x.why] || '') + ', ' + e(x.at).replace('T', ' ').slice(0, 16) + '</li>').join('') + '</ul>' : '<p>No reports.</p>') + '</body></html>');
  }
  if (u.pathname !== '/') { res.writeHead(404, H); return res.end('Not found'); }
  const k = u.searchParams.get('key'), o = u.searchParams.get('owner');
  if (o !== null) return ownerPage(req, res, H, o);
  if (k) {
    if (same(k, FRIENDS)) H['Set-Cookie'] = 'lab13f=' + FRIENDS + cookieOpt(req);
    H.Location = '/'; res.writeHead(302, H); return res.end();
  }
  H['Content-Type'] = 'text/html; charset=utf-8';
  if (!allowed(req)) { res.writeHead(403, H); return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Lab 13</title><body style="background:#0b0a0d;color:#f1ece2;font:18px system-ui;padding:40px"><h1>This game is private</h1><p>Open it with the invite link from the person who runs it.</p>'); }
  // the itch.io page shows the game inside a frame. Only itch.io can, and only the game itself, never the owner page
  if (PUBLIC) { delete H['X-Frame-Options']; H['Content-Security-Policy'] = "frame-ancestors 'self' https://itch.io https://*.itch.io https://*.itch.zone" + (process.env.TEST_FRAME ? ' ' + process.env.TEST_FRAME : ''); }
  res.writeHead(200, H); res.end(page());
});

// ───────── WebSocket ─────────
const people = new Set(), rooms = new Map(), addr = new Map();
function frame(s) { const b = Buffer.from(s), n = b.length, h = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const q = Buffer.alloc(10); q[0] = 0x81; q[1] = 127; q.writeBigUInt64BE(BigInt(n), 2); return q; })(); return Buffer.concat([h, b]); }
const raw = (c, f) => { if (c.dead) return; if (c.s.writableLength > MAX_BUFFER) return drop(c); c.s.write(f); };
const send = (c, m) => raw(c, frame(JSON.stringify(m)));
function drop(c) { if (c.dead) return; c.dead = true; people.delete(c); const n = (addr.get(c.ip) || 1) - 1; n ? addr.set(c.ip, n) : addr.delete(c.ip); for (const r of [...c.rooms]) leave(c, r); c.s.destroy(); }
function leave(c, name) { const r = rooms.get(name); c.rooms.delete(name); delete c.since[name]; if (!r || !r.in.delete(c)) return; r.left.add(c.peer); r.new.delete(c); if (!r.in.size) rooms.delete(name); }

server.on('upgrade', (req, s) => {
  const bad = m => { s.end('HTTP/1.1 ' + m + '\r\nConnection: close\r\n\r\n'); };
  const key = req.headers['sec-websocket-key'], origin = req.headers.origin;
  let host = ''; try { host = new URL(origin).host; } catch (e) {}
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') return bad('400 Bad Request');
  if (host !== req.headers.host || !allowed(req)) return bad('403 Forbidden');
  const ip = addrOf(req);
  if (people.size >= MAX_PEOPLE || (addr.get(ip) || 0) >= MAX_PER_ADDRESS) return bad('503 Service Unavailable');
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  s.setNoDelay(true); addr.set(ip, (addr.get(ip) || 0) + 1);
  const c = { s, ip, peer: rnd(8), id: null, owner: isOwner(req), net: crypto.createHmac('sha256', PASS).update('net|' + ip).digest('hex').slice(0, 12), rooms: new Set(), since: {}, buf: Buffer.alloc(0), part: null, alive: true, msgs: 0, voice: 0, fed: 0, dead: false };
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
    send(c, { t: 'me', id: c.id, peer: c.peer, owner: c.owner, roles }); seen.ids.add(c.id); stats(c.owner ? c : null);
    // a timeout is also kept as a sealed note on the device, so it still counts after this server restarts
    const [t, sig] = String(m.note || '').split('.'), left = +t; if (sig && left > Date.now() && left < Date.now() + OUT + 6e4 && same(sig, seal(c.id, t)) && !lifted.has(c.id)) { if (!isOut(c.id)) { outs.set(c.id, left); keepOuts(); } }
    if (goldNote(m.gold)) tellGold(); else send(c, goldMsg());
    const o = c.owner ? 0 : isOut(c.id); return send(c, o ? { t: 'out', until: o, note: noteFor(c.id, o) } : { t: 'back' });
  }
  if (!c.id) return;
  if (m.t === 'join' && okRoom(m.r) && !c.owner && isOut(c.id)) return send(c, { t: 'in', r: m.r, no: 1 });
  if (m.t === 'join' && okRoom(m.r) && c.kicked && c.kicked[m.r] > Date.now()) return send(c, { t: 'in', r: m.r, no: 1 });
  if (m.t === 'join' && okRoom(m.r)) {
    if (c.rooms.size >= 3 && !c.rooms.has(m.r)) return send(c, { t: 'in', r: m.r, no: 1 });
    let r = rooms.get(m.r); if (!r) rooms.set(m.r, r = { in: new Map(), new: new Set(), left: new Set() });
    // one extra is let in for a moment: the game sees the lobby is full and moves on to the next one
    if (!r.in.has(c) && r.in.size > MAX_ROOM) return send(c, { t: 'in', r: m.r, no: 1 });
    if (!r.in.has(c)) r.in.set(c, {}); r.new.add(c); c.rooms.add(m.r); if (!c.since[m.r]) c.since[m.r] = Date.now();
    return send(c, { t: 'in', r: m.r, p: [...r.in].filter(([q]) => q !== c).map(([q, d]) => [q.peer, q.id, d]) });
  }
  const r = okRoom(m.r) && rooms.get(m.r);
  if (m.t === 'leave' && okRoom(m.r)) return leave(c, m.r);
  if (m.t === 'mod') return hammer(c, m);
  if (m.t === 'report' && typeof m.p === 'string') return report(c, m);
  if (m.t === 'feed') { const g = goldNow(); if (g.n < FULL && ++c.fed <= 4) { g.n++; if (g.n === FULL) console.log('The Goldmaw is full. Presents for everybody'); store('gold.json', g); tellGold(); } return; }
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
setInterval(() => { for (const c of people) { c.msgs = 0; c.voice = 0; c.fed = 0; c.ham = 0; } }, 1000);
setInterval(() => { for (const c of [...people]) { if (!c.alive) { drop(c); continue; } c.alive = false; c.s.write(Buffer.from([0x89, 0])); } }, 20000);

// ───────── this part runs in the player's browser, before the game ─────────
function client() {
  let tok = ''; try { tok = localStorage.getItem('lab13tok') || ''; } catch (e) {}
  if (!/^[a-f0-9]{32}$/.test(tok)) { tok = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); try { localStorage.setItem('lab13tok', tok); } catch (e) {} }
  let ws = null, me = null, wait = 500, ready, roles = {}; const first = new Promise(f => ready = f), rooms = new Map(), subs = new Set();
  const out = m => { if (ws && ws.readyState === 1 && me) ws.send(JSON.stringify(m)); };
  window.LAB13_REPORT = (p, n, why) => { if (!(ws && ws.readyState === 1 && me)) return false; out({ t: 'report', p, n, why }); return true; };
  window.LAB13_FEED = () => { if (!(ws && ws.readyState === 1 && me)) return false; out({ t: 'feed' }); return true; };
  window.LAB13_MOD = (k, p, v) => { if (!(ws && ws.readyState === 1 && me)) return false; out({ t: 'mod', k, p, v }); return true; };
  const kept = () => { try { return localStorage.getItem('lab13gold') || ''; } catch (e) { return ''; } };
  const NOTE = 'lab13out', note = v => { try { v === undefined || (v ? localStorage.setItem(NOTE, v) : localStorage.removeItem(NOTE)); return localStorage.getItem(NOTE) || ''; } catch (e) { return ''; } };
  const tellRoles = () => subs.forEach(f => f({ docs: Object.entries(roles).map(([id, v]) => ({ id, data: () => v })), metadata: { fromCache: false } }));
  const peer = (p, by, d) => ({ peer: p, by, isMe: me && by === me.id, sameTab: false, kind: 'viewer', guest: false, presence: d || {}, updatedAt: Date.now() });
  function open() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/');
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hi', tok, note: note(), gold: kept() }));
    ws.onclose = () => { me = null; rooms.forEach(r => { r.P.clear(); r.snap(); }); setTimeout(open, wait); wait = Math.min(wait * 2, 10000); };
    ws.onmessage = e => {
      const m = JSON.parse(e.data), r = m.r && rooms.get(m.r);
      if (m.t === 'me') { me = m; wait = 500; roles = m.roles || {}; ready(); tellRoles(); rooms.forEach((_, n) => out({ t: 'join', r: n })); }
      if (m.t === 'roles') { roles = m.roles; tellRoles(); }
      if (m.t === 'gold') { window.LAB13_GOLD = { day: m.day, n: m.n }; try { localStorage.setItem('lab13gold', m.note); } catch (e) {} if (window.LAB13_GOLDF) window.LAB13_GOLDF(); }
      if (m.t === 'stats' && window.LAB13_STATS) window.LAB13_STATS(m.n, m.d);
      if (m.t === 'fling' && window.LAB13_FLUNG) window.LAB13_FLUNG(m.v, m.o);
      if (m.t === 'kick' && window.LAB13_KICKED) window.LAB13_KICKED();
      if (m.t === 'said' && window.LAB13_SAID) window.LAB13_SAID(m.m);
      if (m.t === 'out') { try { m.why ? localStorage.setItem('lab13why', m.why) : 0; window.LAB13_WHY = localStorage.getItem('lab13why') || ''; } catch (e) {} } if (m.t === 'back') { window.LAB13_WHY = ''; try { localStorage.removeItem('lab13why'); } catch (e) {} }
      if (m.t === 'out' || m.t === 'back') { const was = window.LAB13_OUT || 0; window.LAB13_OUT = m.t === 'out' ? m.until : 0; note(m.t === 'out' ? m.note : ''); if (window.LAB13_OUTF && (window.LAB13_OUT || was)) window.LAB13_OUTF(); }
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
