// Runs on a computer at home: serves the remote to your phone and passes taps on to the TV.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, localAddresses } from './lib/discover.js';
import { startFakeTV } from './lib/fake-tv.js';
import { TV } from './lib/tv.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

class UserError extends Error {}

export function isPrivateAddress(host) {
  if (net.isIPv4(host) === false) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// Refuse other websites that try to drive the remote through a browser on this network.
export function isTrustedRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const name = host.replace(/:\d+$/, '');
  const local = net.isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.') || name.endsWith('.local')
    || name === os.hostname().toLowerCase();
  if (!name || !local) return false;
  const { origin } = req.headers;
  return !origin || origin.toLowerCase() === `http://${host}`;
}

export async function createApp({ dataDir = path.join(ROOT, '.data'), demo = false, fakeOptions = {} } = {}) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(dataDir, 'config.json');
  let config = { host: null, favorites: [] };
  try { config = { ...config, ...JSON.parse(fs.readFileSync(configFile, 'utf8')) }; } catch { /* first run */ }
  const save = () => fs.writeFileSync(configFile, JSON.stringify(config, null, 2), { mode: 0o600 });

  const clients = new Set();
  let tv = null;
  let screen = null;
  let fake = null;
  const snapshot = () => ({
    ...(tv ? tv.state : { status: 'setup' }), host: config.host, favorites: config.favorites, demo, screen,
  });
  const broadcast = () => { for (const res of clients) res.write(`data: ${JSON.stringify(snapshot())}\n\n`); };

  function connect(host) {
    tv?.close();
    config.host = host;
    save();
    tv = new TV({ ...(fake ? { url: fake.url } : { host }), keyFile: path.join(dataDir, `key-${host}`) });
    tv.on('state', broadcast);
    broadcast();
  }

  if (demo) {
    fake = await startFakeTV({ ...fakeOptions, onChange: (s) => { screen = s; broadcast(); } });
    connect('demo');
  } else if (config.host) connect(config.host);

  const str = (v, max, what) => {
    if (typeof v !== 'string' || !v || v.length > max) throw new UserError(`Invalid ${what}`);
    return v;
  };
  const linked = () => {
    if (tv?.state.status !== 'connected') throw new UserError('The TV is not connected');
    return tv;
  };
  const api = {
    discover: async () => ({ tvs: demo ? [{ host: 'demo', name: 'Demo TV' }] : await discover() }),
    connect: ({ host }) => {
      if (!demo && !isPrivateAddress(host)) throw new UserError('Enter the TV’s address on your home network, like 192.168.1.20');
      connect(demo ? 'demo' : host);
    },
    forget: async () => { await tv?.close(); tv = null; config.host = null; save(); broadcast(); },
    retry: () => { tv?.retry(); },
    favorites: ({ favorites }) => {
      if (!Array.isArray(favorites) || favorites.length > 60) throw new UserError('Invalid favorites');
      config.favorites = favorites.map((f) => ({
        type: f?.type === 'app' ? 'app' : 'channel',
        id: f?.id ? str(f.id, 200, 'favorite') : null,
        number: f?.number ? str(f.number, 12, 'channel number') : null,
        name: String(f?.name ?? '').slice(0, 60),
      })).filter((f) => f.id || (f.type === 'channel' && f.number));
      save();
      broadcast();
    },
    button: ({ name }) => linked().button(str(name, 20, 'button')),
    volume: ({ direction }) => linked().volume(direction),
    mute: () => linked().mute(),
    type: ({ text }) => linked().type(str(text, 2000, 'text')),
    erase: ({ count }) => linked().erase(Math.min(500, Math.max(1, Number(count) || 1))),
    submit: () => linked().submit(),
    channel: ({ id, number }) => linked().channel(id ? { id: str(id, 200, 'channel') } : { number: str(number, 12, 'channel number') }),
    app: ({ id }) => linked().launch(str(id, 200, 'app')),
    input: ({ id }) => linked().input(str(id, 60, 'input')),
    channels: async () => ({ items: await linked().channels() }),
    apps: async () => ({ items: await linked().apps() }),
    inputs: async () => ({ items: await linked().inputs() }),
    off: () => linked().off(),
    wake: async () => {
      if (!tv?.state.canWake) throw new UserError('Connect to the TV once while it is on. After that the app can turn it on.');
      await tv.wake();
    },
  };

  const server = http.createServer(async (req, res) => {
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (!isTrustedRequest(req)) return json(403, { error: 'Not allowed' });
    const { pathname } = new URL(req.url, 'http://x');

    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      const beat = setInterval(() => res.write(': \n\n'), 20000);
      res.on('close', () => { clearInterval(beat); clients.delete(res); });
      return;
    }
    if (pathname.startsWith('/api/')) {
      const name = pathname.slice(5);
      if (!Object.hasOwn(api, name)) return json(404, { error: 'Unknown request' });
      if (req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(405, { error: 'Not allowed' });
      try {
        let raw = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 50000) throw new UserError('Too much data');
        }
        let body;
        try { body = JSON.parse(raw || '{}'); } catch { throw new UserError('Invalid request'); }
        return json(200, { ok: true, ...((await api[name](body || {})) || {}) });
      } catch (err) {
        return json(err instanceof UserError ? 400 : 502, { error: err.message });
      }
    }

    const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : path.basename(pathname));
    fs.readFile(file, (err, data) => {
      if (err) return json(404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });
  const stop = async () => {
    for (const res of clients) res.end();
    await tv?.close();
    await fake?.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  };
  return { server, stop, fake };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo');
  const port = Number(process.env.PORT) || 8080;
  const dataDir = demo ? fs.mkdtempSync(path.join(os.tmpdir(), 'tv-remote-demo-')) : undefined;
  const { server } = await createApp({ demo, dataDir });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the remote already running?` : err.message);
    process.exit(1);
  });
  server.listen(port, () => {
    console.log(`\nTV remote is running${demo ? ' with a pretend TV' : ''}. Leave this window open.\n`);
    console.log(`  On this computer:        http://localhost:${port}`);
    for (const a of localAddresses()) console.log(`  On your phone (same Wi-Fi): http://${a}:${port}`);
    console.log('');
  });
}
