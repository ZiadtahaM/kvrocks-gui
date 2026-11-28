// Kvrocks GUI server: serves the built UI and proxies Redis-protocol traffic for it.
//
// The browser cannot open TCP sockets, so every ioredis client lives here. The UI's
// src/web/remoteRedis.js mirrors the ioredis API and forwards calls over one WebSocket
// per tab (/ws). Connections belong to the socket that opened them and die with it.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { list as commandList } from '@ioredis/commands';
import { encode, decode } from './codec.mjs';
import { createFactory } from './redisFactory.mjs';
import { keyStats } from './keyStats.mjs';

const require = createRequire(import.meta.url);
const { writeCMD } = require('../src/commands.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, '..', 'dist');
const HOST = process.env.KVGUI_HOST || '127.0.0.1';
const PORT = Number(process.env.KVGUI_PORT || 8484);
const USER = process.env.KVGUI_USER || 'admin';
const PASSWORD = process.env.KVGUI_PASSWORD || '';
// dataset presets (sample queries + key descriptions), one JSON file each
const PRESETS_DIR = path.resolve(process.env.KVGUI_PRESETS_DIR || path.join(here, '..', 'presets'));
const ALLOWED_ORIGINS = (process.env.KVGUI_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

// Connections offered on first launch (the UI adds them once to its saved list).
function defaultConnections() {
  if (process.env.KVGUI_DEFAULT_CONNECTIONS) {
    try { return JSON.parse(process.env.KVGUI_DEFAULT_CONNECTIONS); } catch { return []; }
  }
  return [{
    name: process.env.KVROCKS_NAME || 'kvrocks',
    host: process.env.KVROCKS_HOST || '127.0.0.1',
    port: Number(process.env.KVROCKS_PORT || 6666),
    separator: ':',
  }];
}

// Read on every request so presets can be edited without a restart. Broken files are skipped.
function loadPresets() {
  let files = [];
  try {
    files = fs.readdirSync(PRESETS_DIR).filter(f => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return files.flatMap((f) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(PRESETS_DIR, f), 'utf8'))];
    } catch (e) {
      console.warn(`[kvrocks-gui] skipping preset ${f}: ${e.message}`);
      return [];
    }
  });
}

// Methods the UI may invoke: every Redis command ioredis knows (plain and *Buffer) + call.
const ALLOWED = new Set(['call', 'callBuffer', 'quit', 'disconnect']);
for (const name of commandList) {
  if (name === 'monitor') continue; // has its own op
  ALLOWED.add(name);
  ALLOWED.add(`${name}Buffer`);
}

// Read-only connections also refuse these admin commands (ARDM only blocked writeCMD).
const READONLY_EXTRA = new Set(['FLUSHDB', 'FLUSHALL', 'CONFIG', 'NAMESPACE', 'COMPACT', 'SHUTDOWN',
  'CLUSTERX', 'BGSAVE', 'FLUSHBACKUP', 'SLAVEOF', 'REPLICAOF', 'DEBUG', 'SCRIPT', 'FUNCTION', 'ACL']);
const READONLY_SAFE_SUB = { CONFIG: ['GET'], NAMESPACE: ['GET'], CLUSTERX: ['VERSION'], SCRIPT: ['EXISTS'] };

function commandName(method, args) {
  if (method === 'call' || method === 'callBuffer') {
    return { name: String(args[0] ?? '').toUpperCase(), sub: String(args[1] ?? '').toUpperCase() };
  }
  return { name: method.replace(/Buffer$/, '').toUpperCase(), sub: String(args[0] ?? '').toUpperCase() };
}

function blockedInReadOnly(method, args) {
  const flat = (method === 'call' || method === 'callBuffer') ? [args[0], ...[].concat(args.slice(1)).flat()] : args;
  const { name, sub } = commandName(method, flat);
  if (writeCMD[name]) return true;
  if (READONLY_EXTRA.has(name)) return !(READONLY_SAFE_SUB[name] || []).includes(sub);
  return false;
}

function publicOptions(client) {
  const o = client.isCluster ? (client.options.redisOptions || {}) : client.options;
  return {
    host: o.host, port: o.port, connectionName: o.connectionName, db: o.db, username: o.username,
    connectionReadOnly: !!o.connectionReadOnly, natMap: client.options.natMap,
  };
}

function nodeList(client) {
  if (!client.isCluster) return null;
  return client.nodes('master').map(n => ({ nid: `${n.options.host}:${n.options.port}`, options: publicOptions(n) }));
}

function condition(client) {
  if (client.isCluster || !client.condition) return null;
  const sub = client.condition.subscriber;
  return { select: client.condition.select, subscriber: sub ? { set: sub.set } : false };
}

// ---------------------------------------------------------------- per-socket session
class Session {
  constructor(ws) {
    this.ws = ws;
    this.conns = new Map(); // cid -> { client, readOnly, owner }
  }

  send(msg) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(encode(msg)));
  }

  emit(cid, event, ...args) {
    this.send({ event, cid, args });
  }

  attach(cid, client, readOnly) {
    this.conns.set(cid, { client, readOnly });
    if (client.isCluster) {
      // registered before 'ready' is forwarded: the UI scans nodes() as soon as it sees ready
      const nodes = () => this.emit(cid, 'nodes', nodeList(client));
      client.on('ready', nodes);
      client.on('refresh', nodes);
      client.on('+node', nodes);
      client.on('-node', nodes);
    }
    const forward = ev => client.on(ev, (...a) => this.emit(cid, ev, ...a));
    ['ready', 'end', 'close', 'reconnecting', 'message', 'pmessage'].forEach(forward);
    client.on('error', e => this.emit(cid, 'error', { message: e && e.message ? e.message : String(e) }));
    return { options: publicOptions(client), isCluster: !!client.isCluster, nodes: nodeList(client),
      status: client.status, condition: condition(client) };
  }

  get(cid) {
    const c = this.conns.get(cid);
    if (!c) throw new Error('Connection is closed');
    return c;
  }

  async op(msg) {
    switch (msg.op) {
      case 'connect': {
        const { cid, host, port, auth, config, sshOptions } = msg;
        const factory = createFactory({ onRetryExhausted: () => this.emit(cid, 'retryExhausted') });
        const client = sshOptions
          ? await factory.createSSHConnection(sshOptions, host, port, auth, config)
          : factory.createConnection(host, port, auth, config);
        return this.attach(cid, client, !!config.connectionReadOnly);
      }
      case 'duplicate': {
        const src = this.get(msg.from);
        const dup = src.client.duplicate();
        return this.attach(msg.cid, dup, src.readOnly);
      }
      case 'cmd': {
        const { client, readOnly } = this.get(msg.cid);
        const { method } = msg;
        const args = msg.args || [];
        if (!ALLOWED.has(method)) throw new Error(`Method "${method}" is not allowed`);
        if (readOnly && blockedInReadOnly(method, args)) {
          throw new Error('You are in readonly mode! Unable to execute write command!');
        }
        let target = client;
        if (msg.nid) {
          target = client.nodes('all').find(n => `${n.options.host}:${n.options.port}` === msg.nid);
          if (!target) throw new Error(`Cluster node ${msg.nid} is gone`);
        }
        const result = await target[method](...args);
        return { result, condition: condition(client) };
      }
      case 'multi': {
        const { client, readOnly } = this.get(msg.cid);
        for (const [m, ...a] of msg.commands) {
          if (!ALLOWED.has(m)) throw new Error(`Method "${m}" is not allowed`);
          if (readOnly && blockedInReadOnly(m, a)) throw new Error('You are in readonly mode! Unable to execute write command!');
        }
        const result = await client.multi(msg.commands)[msg.buffer ? 'execBuffer' : 'exec']();
        return { result };
      }
      case 'monitor': {
        const { client } = this.get(msg.cid);
        const monitor = await client.monitor();
        this.conns.set(msg.mid, { client: monitor, readOnly: true });
        monitor.on('monitor', (...a) => this.emit(msg.mid, 'monitor', ...a));
        return {};
      }
      case 'keyStats': {
        // read-only: SCAN, TYPE, *LEN/ZCARD, ZRANGE
        const { client } = this.get(msg.cid);
        return { result: await keyStats(client, msg) };
      }
      case 'noRetry': {
        const { client } = this.get(msg.cid);
        if (client.isCluster) client.options.clusterRetryStrategy = () => null;
        else client.options.retryStrategy = () => false;
        return {};
      }
      case 'close': {
        this.close(msg.cid);
        return {};
      }
      default:
        throw new Error(`Unknown op ${msg.op}`);
    }
  }

  close(cid) {
    const c = this.conns.get(cid);
    if (!c) return;
    this.conns.delete(cid);
    try { c.client.disconnect(); } catch { /* already gone */ }
    (c.client.sshTunnels || []).forEach((s) => { try { s.close(); } catch { /* ignore */ } });
  }

  closeAll() {
    [...this.conns.keys()].forEach(cid => this.close(cid));
  }
}

// ---------------------------------------------------------------- http + ws
function authorized(req) {
  if (!PASSWORD) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return u === USER && p.join(':') === PASSWORD;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser client
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (authorized(req)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Kvrocks GUI"').status(401).send('Authentication required');
});
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.get('/api/defaults', (req, res) => res.json({ connections: defaultConnections() }));
app.get('/api/presets', (req, res) => res.json(loadPresets()));
app.use(express.static(DIST, { index: 'index.html' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws' || !authorized(req) || !sameOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  const session = new Session(ws);
  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = decode(JSON.parse(raw));
    } catch {
      return;
    }
    try {
      const result = await session.op(msg);
      session.send({ id: msg.id, ok: true, ...result });
    } catch (e) {
      session.send({ id: msg.id, ok: false, error: e && e.message ? e.message : String(e) });
    }
  });
  ws.on('close', () => session.closeAll());
});

server.listen(PORT, HOST, () => {
  console.log(`Kvrocks GUI listening on http://${HOST}:${PORT}${PASSWORD ? ' (basic auth on)' : ''}`);
});
