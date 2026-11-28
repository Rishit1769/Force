'use strict';
// FORCE egress proxy. Runs in its own container on force-int (internal) + force-ext.
// Workers have no other route out.
//  :8080  read-only package mirror: GET/HEAD only, no request bodies, no auth headers,
//         fixed upstreams (npm registry, PyPI); metadata links rewritten back to this mirror.
//  :3128  forward proxy: CONNECT only to hosts in ALLOW_CONNECT (default: none). Everything else 403.
// Every decision is appended as JSON to /log/egress.jsonl (and stdout).
const http = require('http');
const https = require('https');
const net = require('net');
const { lookup } = require('node:dns');
const fs = require('fs');

const SELF = process.env.MIRROR_BASE || 'http://force-proxy:8080';
const ALLOW_CONNECT = (process.env.ALLOW_CONNECT || '').split(',').map(s => s.trim()).filter(Boolean);
const MAX_URL = 2048;
const MAX_METADATA_BYTES = 32 * 1024 * 1024;
const LOG = `/log/${(process.env.LOG_NAME || 'egress').replace(/[^A-Za-z0-9_-]/g, '')}.jsonl`;
const ROUTES = {
  npm: 'registry.npmjs.org',
  pypi: 'pypi.org',
  pyfiles: 'files.pythonhosted.org',
};
const REWRITE = [
  ['https://registry.npmjs.org/', `${SELF}/npm/`],
  ['http://registry.npmjs.org/', `${SELF}/npm/`],
  ['https://files.pythonhosted.org/', `${SELF}/pyfiles/`],
  ['https://pypi.org/', `${SELF}/pypi/`],
];

let logFd = null;
try { logFd = fs.openSync(LOG, 'a'); } catch { /* stdout only */ }
function log(ev) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...ev }) + '\n';
  process.stdout.write(line);
  if (logFd !== null) { try { fs.writeSync(logFd, line); } catch { /* ignore */ } }
}
const clip = s => String(s).slice(0, 200);

function deny(res, code, why, ev) {
  log({ d: 'deny', why, ...ev });
  res.writeHead(code, { 'content-type': 'text/plain' });
  res.end(`force-proxy: denied (${why})\n`);
}

function isText(ct) {
  return /json|html|text|xml/i.test(ct || '');
}

function rewrite(body) {
  let s = body;
  for (const [a, b] of REWRITE) s = s.split(a).join(b);
  return s;
}

const mirror = http.createServer((req, res) => {
  const ev = { port: 8080, m: req.method, u: clip(req.url), src: req.socket.remoteAddress };
  if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 405, 'method', ev);
  if ((req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding']) {
    return deny(res, 400, 'request body', ev);
  }
  if (req.headers.authorization || req.headers['proxy-authorization'] || req.headers.cookie) {
    return deny(res, 400, 'credential headers', ev);
  }
  if (req.url.length > MAX_URL) return deny(res, 414, 'url too long', ev);
  const m = /^\/(npm|pypi|pyfiles)(\/[^#]*)$/.exec(req.url);
  if (!m) return deny(res, 404, 'unknown route', ev);
  const host = ROUTES[m[1]];
  const path = m[2];
  if (path.includes('..') || path.includes('\\') || /%2e%2e/i.test(path)) return deny(res, 400, 'path', ev);
  const headers = {
    'user-agent': 'force-proxy',
    accept: m[1] === 'npm' && req.headers.accept?.includes('application/vnd.npm.install-v1+json')
      ? 'application/vnd.npm.install-v1+json' : '*/*',
    'accept-encoding': 'identity',
  };
  const up = https.request({ host, port: 443, path, method: req.method, headers, timeout: 60000 }, upr => {
    const ct = upr.headers['content-type'] || '';
    const out = { 'content-type': ct };
    if (upr.statusCode >= 300 && upr.statusCode < 400 && upr.headers.location) {
      const loc = rewrite(upr.headers.location);
      if (!loc.startsWith(SELF + '/')) { upr.resume(); return deny(res, 502, 'redirect off-mirror', { ...ev, loc: clip(upr.headers.location) }); }
      out.location = loc;
      res.writeHead(upr.statusCode, out); upr.resume(); res.end();
      return log({ d: 'allow', ...ev, host, s: upr.statusCode });
    }
    if (isText(ct)) {
      const chunks = [];
      let bytes = 0;
      upr.on('data', c => {
        bytes += c.length;
        if (bytes > MAX_METADATA_BYTES) {
          upr.destroy();
          if (!res.headersSent) deny(res, 502, 'metadata too large', ev);
          return;
        }
        chunks.push(c);
      });
      upr.on('error', () => {
        if (!res.headersSent) deny(res, 502, 'upstream response failed', ev);
        else res.destroy();
      });
      upr.on('end', () => {
        const body = Buffer.from(rewrite(Buffer.concat(chunks).toString('utf8')), 'utf8');
        out['content-length'] = body.length;
        res.writeHead(upr.statusCode, out);
        res.end(req.method === 'HEAD' ? undefined : body);
        log({ d: 'allow', ...ev, host, s: upr.statusCode, b: body.length });
      });
    } else {
      if (upr.headers['content-length']) out['content-length'] = upr.headers['content-length'];
      res.writeHead(upr.statusCode, out);
      upr.pipe(res);
      upr.on('end', () => log({ d: 'allow', ...ev, host, s: upr.statusCode }));
    }
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', e => { if (!res.headersSent) deny(res, 502, 'upstream ' + e.message, ev); else res.destroy(); });
  up.end();
});

const forward = http.createServer((req, res) => deny(res, 403, 'plain http forward', { port: 3128, m: req.method, u: clip(req.url) }));
function publicIPv4(address) {
  const [a, b, c] = address.split('.').map(Number);
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

forward.on('connect', (req, sock, head) => {
  const host = /^([a-z0-9.-]+):443$/i.exec(req.url)?.[1]?.toLowerCase();
  const ev = { port: 3128, m: 'CONNECT', u: clip(req.url), src: sock.remoteAddress };
  const reject = (why) => {
    log({ d: 'deny', why, ...ev });
    sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  };
  sock.on('error', () => sock.destroy());
  if (!host || net.isIP(host) || !ALLOW_CONNECT.includes(host)) {
    return reject('connect not allowlisted');
  }
  if (req.headers.authorization || req.headers['proxy-authorization'] || req.headers.cookie) {
    return reject('credential headers');
  }
  lookup(host, { family: 4, all: true }, (error, addresses) => {
    if (sock.destroyed) return;
    if (error || addresses.length === 0 || addresses.some(({ address }) => !publicIPv4(address))) {
      return reject('no permitted public address');
    }
    const upstream = net.connect(443, addresses[0].address);
    upstream.setTimeout(15_000, () => upstream.destroy());
    upstream.on('error', () => sock.destroy());
    upstream.on('close', () => sock.destroy());
    sock.on('close', () => upstream.destroy());
    upstream.once('connect', () => {
      upstream.setTimeout(0);
      log({ d: 'allow', ...ev });
      sock.write('HTTP/1.1 200 OK\r\n\r\n');
      upstream.write(head);
      upstream.pipe(sock).pipe(upstream);
    });
  });
});

mirror.listen(8080, '0.0.0.0', () => log({ d: 'listen', port: 8080 }));
forward.listen(3128, '0.0.0.0', () => log({ d: 'listen', port: 3128, allowConnect: ALLOW_CONNECT }));
