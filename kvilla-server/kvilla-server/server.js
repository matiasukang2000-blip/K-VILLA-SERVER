'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
let webpush = null; try { webpush = require('web-push'); } catch (_) {}

const PORT = process.env.PORT || 3000;
const PASS = process.env.STORE_PASSWORD || '';
if (PASS.length < 6) { console.error('ERROR: define STORE_PASSWORD (mínimo 6 caracteres).'); process.exit(1); }
const SECRET = process.env.SECRET || crypto.createHash('sha256').update('kvilla|' + PASS).digest('hex');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data'); fs.mkdirSync(DATA, { recursive: true });

// ---------- persistencia simple en archivos JSON ----------
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (_) { return d; } };
const timers = {};
function save(f, obj) { clearTimeout(timers[f]); timers[f] = setTimeout(() => { const p = path.join(DATA, f); fs.writeFile(p + '.tmp', JSON.stringify(obj), err => { if (!err) fs.rename(p + '.tmp', p, () => {}); }); }, 200); }
const db = rd('orders.json', { seq: 0, orders: [] });
const push = rd('push.json', { subs: [] });
let vapid = rd('vapid.json', null);
if (webpush) {
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) vapid = { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE };
  if (!vapid) { vapid = webpush.generateVAPIDKeys(); fs.writeFileSync(path.join(DATA, 'vapid.json'), JSON.stringify(vapid)); }
  webpush.setVapidDetails('mailto:' + (process.env.VAPID_EMAIL || 'admin@kvilla.example'), vapid.publicKey, vapid.privateKey);
}

// ---------- seguridad ----------
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
const mkTok = () => { const exp = String(Date.now() + 30 * 864e5); return exp + '.' + sign(exp); };
function okTok(t) { if (!t) return false; const [exp, sig] = String(t).split('.'); if (!exp || !sig || +exp < Date.now()) return false; const a = Buffer.from(sig), b = Buffer.from(sign(exp)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const getTok = (req, u) => (req.headers.authorization || '').replace(/^Bearer /, '') || u.searchParams.get('token');
const hits = {};
function limited(key, max, ms) { const n = Date.now(); const a = (hits[key] = (hits[key] || []).filter(t => n - t < ms)); if (a.length >= max) return true; a.push(n); return false; }
setInterval(() => { const n = Date.now(); for (const k in hits) { hits[k] = hits[k].filter(t => n - t < 36e5); if (!hits[k].length) delete hits[k]; } }, 6e5).unref();
const ip = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

// ---------- SSE ----------
const storeStreams = new Set(), orderStreams = new Map();
const sse = (res, ev, d) => res.write('event: ' + ev + '\ndata: ' + JSON.stringify(d) + '\n\n');
function openSSE(req, res) { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.write(': ok\n\n'); }
setInterval(() => { storeStreams.forEach(r => r.write(': ping\n\n')); orderStreams.forEach(s => s.forEach(r => r.write(': ping\n\n'))); }, 20000).unref();

// ---------- pedidos ----------
const STATUS = ['new', 'cook', 'way', 'arr'];
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
function cleanOrder(b) {
  const name = str(b.name, 100), phone = str(b.phone, 40);
  const type = b.type === 'delivery' || b.type === 'pickup' ? b.type : null;
  const pay = /^[a-z_]{1,20}$/.test(b.pay || '') ? b.pay : null;
  if (!name || !phone || !type || !pay || !Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60) return null;
  const lines = [];
  for (const l of b.lines) {
    const q = Math.floor(+l.q), p = +l.p, n = str(l.n, 120);
    if (!n || !(q >= 1 && q <= 99) || !(p >= 0 && p <= 1e7)) return null;
    lines.push({ n, q, p });
  }
  const map = str(b.map, 500);
  return { name, phone, email: str(b.email, 120), addr: str(b.addr, 300), map: /^https?:\/\//i.test(map) ? map : '', type, pay, lines, total: lines.reduce((s, l) => s + l.q * l.p, 0) };
}
function pushAll(o) {
  if (!webpush || !push.subs.length) return;
  const payload = JSON.stringify({ title: '🔔 Nuevo pedido #' + o.id, body: o.name + ' · Gs. ' + String(o.total).replace(/\B(?=(\d{3})+(?!\d))/g, '.'), tag: 'order-' + o.id });
  push.subs.slice().forEach(s => webpush.sendNotification(s, payload, { TTL: 3600, urgency: 'high' }).catch(e => {
    if (e.statusCode === 404 || e.statusCode === 410) { push.subs = push.subs.filter(x => x.endpoint !== s.endpoint); save('push.json', push); }
    else console.error('push error', e.statusCode || e.message);
  }));
}
function setStatus(o, s) { o.status = s; save('orders.json', db); storeStreams.forEach(r => sse(r, 'status', { id: o.id, status: s })); (orderStreams.get(o.id) || []).forEach(r => sse(r, 'status', { status: s })); }

// ---------- estáticos ----------
const pub = path.join(__dirname, 'public');
const idx = fs.readFileSync(path.join(pub, 'index.html')), idxGz = zlib.gzipSync(idx, { level: 6 });
const etag = '"' + crypto.createHash('sha1').update(idx).digest('hex') + '"';
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' };

function body(req, max = 20000) { return new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > max) { no(new Error('big')); req.destroy(); } }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(e); } }); req.on('error', no); }); }
const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); return res.end(); }
      const gz = /gzip/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, ...(gz ? { 'Content-Encoding': 'gzip' } : {}), ...SEC });
      return res.end(gz ? idxGz : idx);
    }
    if (req.method === 'GET' && p === '/sw.js') { res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache', ...SEC }); return res.end(fs.readFileSync(path.join(pub, 'sw.js'))); }
    if (p === '/api/health') return send(res, 200, { ok: true, orders: db.orders.length, push: !!webpush, subs: push.subs.length });

    // --- cliente: crear pedido ---
    if (req.method === 'POST' && p === '/api/orders') {
      if (limited('o:' + ip(req), 8, 6e5)) return send(res, 429, { error: 'demasiados pedidos, espera unos minutos' });
      const c = cleanOrder(await body(req)); if (!c) return send(res, 400, { error: 'pedido inválido' });
      const o = { id: ++db.seq, ...c, status: 'new', ts: Date.now() };
      db.orders.push(o); if (db.orders.length > 1000) db.orders.splice(0, db.orders.length - 1000);
      save('orders.json', db);
      storeStreams.forEach(r => sse(r, 'order', o)); pushAll(o);
      return send(res, 200, { id: o.id, status: o.status, ts: o.ts });
    }
    // --- cliente: seguir estado ---
    let m = p.match(/^\/api\/orders\/(\d+)\/stream$/);
    if (req.method === 'GET' && m) {
      const id = +m[1], o = db.orders.find(x => x.id === id); if (!o) return send(res, 404, { error: 'no existe' });
      openSSE(req, res); sse(res, 'status', { status: o.status });
      if (!orderStreams.has(id)) orderStreams.set(id, new Set()); orderStreams.get(id).add(res);
      res.on('close', () => { const s = orderStreams.get(id); if (s) { s.delete(res); if (!s.size) orderStreams.delete(id); } });
      return;
    }
    // --- tienda ---
    if (req.method === 'POST' && p === '/api/store/login') {
      if (limited('l:' + ip(req), 8, 6e5)) return send(res, 429, { error: 'demasiados intentos' });
      const b = await body(req), a = Buffer.from(String(b.password || '')), z = Buffer.from(PASS);
      if (a.length === z.length && crypto.timingSafeEqual(a, z)) return send(res, 200, { token: mkTok() });
      return send(res, 401, { error: 'contraseña incorrecta' });
    }
    if (p.startsWith('/api/store/')) {
      if (!okTok(getTok(req, u))) return send(res, 401, { error: 'no autorizado' });
      if (req.method === 'GET' && p === '/api/store/ping') return send(res, 200, { ok: true });
      if (req.method === 'GET' && p === '/api/store/stream') {
        openSSE(req, res); sse(res, 'init', db.orders.slice(-200)); storeStreams.add(res); res.on('close', () => storeStreams.delete(res)); return;
      }
      if (req.method === 'GET' && p === '/api/store/vapid') return send(res, 200, { key: webpush && vapid ? vapid.publicKey : null });
      if (req.method === 'POST' && p === '/api/store/push') {
        const s = await body(req, 5000);
        if (!webpush || !s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) return send(res, 400, { error: 'suscripción inválida' });
        push.subs = push.subs.filter(x => x.endpoint !== s.endpoint).concat({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } });
        save('push.json', push); return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/store/push-unsub') { const s = await body(req, 2000); push.subs = push.subs.filter(x => x.endpoint !== s.endpoint); save('push.json', push); return send(res, 200, { ok: true }); }
      m = p.match(/^\/api\/store\/orders\/(\d+)\/status$/);
      if (req.method === 'POST' && m) {
        const o = db.orders.find(x => x.id === +m[1]), b = await body(req, 500);
        if (!o) return send(res, 404, { error: 'no existe' }); if (!STATUS.includes(b.status)) return send(res, 400, { error: 'estado inválido' });
        setStatus(o, b.status); return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'no encontrado' });
  } catch (e) { if (!res.headersSent) send(res, 400, { error: 'solicitud inválida' }); }
}).listen(PORT, () => console.log('K-VILLA server en puerto ' + PORT + (webpush ? ' (push activo)' : ' (sin web-push: solo tiempo real)')));
