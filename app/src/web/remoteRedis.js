// Browser stand-in for ioredis. ARDM's components were written against ioredis clients;
// RemoteClient keeps that surface (command methods, *Buffer variants, call/callBuffer,
// scan streams, multi, duplicate, monitor, cluster nodes(), events, options/condition/status)
// and forwards every call to server/index.mjs over a single WebSocket.
import { EventEmitter } from 'events';
import { list as commandList } from '@ioredis/commands';
import { encode, decode } from './codec';

const hide = (obj, key, value) => Object.defineProperty(obj, key, {
  value, writable: true, configurable: true, enumerable: false,
});

let uid = 0;
const nextId = prefix => `${prefix}${Date.now().toString(36)}_${(uid += 1)}`;

// ---------------------------------------------------------------- transport
class Transport {
  constructor() {
    this.pending = new Map();
    this.clients = new Map(); // cid -> RemoteClient / Monitor (event targets)
    this.queue = [];
    this.ws = null;
    this.open = false;
  }

  ensure() {
    if (this.ws) return;
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.queue.splice(0).forEach(m => ws.send(m));
    };
    ws.onmessage = (e) => this.onMessage(decode(JSON.parse(e.data)));
    ws.onclose = () => {
      this.ws = null;
      this.open = false;
      const err = new Error('Lost connection to the Kvrocks GUI server');
      this.pending.forEach(p => p.reject(err));
      this.pending.clear();
      this.clients.forEach((c) => c.serverEvent('error', [{ message: err.message }]));
      this.clients.forEach((c) => c.serverEvent('end', []));
      this.clients.clear();
    };
  }

  request(msg) {
    this.ensure();
    const id = nextId('r');
    const data = JSON.stringify(encode({ ...msg, id }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (this.open) this.ws.send(data);
      else this.queue.push(data);
    });
  }

  onMessage(msg) {
    if (msg.event) {
      const target = this.clients.get(msg.cid);
      target && target.serverEvent(msg.event, msg.args || []);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    msg.ok ? p.resolve(msg) : p.reject(new Error(msg.error));
  }
}

export const transport = new Transport();

// Set by redisClient.js: (record) => void, used for ARDM's command log.
let commandLogger = null;
export function setCommandLogger(fn) { commandLogger = fn; }

// ---------------------------------------------------------------- scan streams
class ScanStream extends EventEmitter {
  constructor(client, method, key, opts = {}) {
    super();
    this.client = client;
    this.method = method;
    this.key = key;
    this.opts = opts;
    this.cursor = '0';
    this.paused = false;
    this.ended = false;
    this.waiter = null;
    setTimeout(() => this.loop(), 0);
  }

  pause() { this.paused = true; }

  resume() {
    this.paused = false;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w();
    }
  }

  destroy() {
    this.ended = true;
    this.resume();
  }

  async loop() {
    try {
      while (!this.ended) {
        if (this.paused) {
          await new Promise((r) => { this.waiter = r; });
          if (this.ended) break;
        }
        const args = this.key === undefined ? [this.cursor] : [this.key, this.cursor];
        this.opts.match && args.push('MATCH', this.opts.match);
        this.opts.type && args.push('TYPE', this.opts.type);
        this.opts.count && args.push('COUNT', String(this.opts.count));
        const reply = await this.client.cmd(this.method, args);
        this.cursor = reply[0].toString();
        this.emit('data', reply[1]);
        if (this.cursor === '0') {
          this.ended = true;
          this.emit('end');
        }
      }
    } catch (e) {
      this.ended = true;
      this.emit('error', e);
    }
  }
}

// ---------------------------------------------------------------- monitor
class Monitor extends EventEmitter {
  constructor(mid) {
    super();
    hide(this, 'mid', mid);
  }

  serverEvent(event, args) {
    event === 'monitor' && this.emit('monitor', ...args);
  }

  disconnect() {
    transport.clients.delete(this.mid);
    return transport.request({ op: 'close', cid: this.mid }).catch(() => {});
  }
}

// ---------------------------------------------------------------- client
export class RemoteClient extends EventEmitter {
  constructor({ cid, nid = null, parent = null, options = {} }) {
    super();
    hide(this, 'cid', cid);
    hide(this, 'nid', nid);
    hide(this, 'parent', parent);
    hide(this, 'nodeClients', []);
    hide(this, 'retryDisabled', false);
    hide(this, 'readyPromise', Promise.resolve());
    this.status = 'connecting';
    this.isCluster = false;
    this.condition = { select: 0, subscriber: false };
    this.options = {};
    this.applyOptions(options);
  }

  applyOptions(opts) {
    const self = this;
    const o = { ...opts };
    // ConnectionDialog sets options.retryStrategy = () => false on test clients
    Object.defineProperty(o, 'retryStrategy', {
      enumerable: false,
      configurable: true,
      get() { return undefined; },
      set() {
        self.retryDisabled = true;
        self.readyPromise.then(() => transport.request({ op: 'noRetry', cid: self.cid })).catch(() => {});
      },
    });
    this.options = o;
  }

  applyInfo(info) {
    this.applyOptions(info.options || {});
    info.condition && (this.condition = info.condition);
    this.setCluster(!!info.isCluster, info.nodes);
  }

  setCluster(isCluster, nodes) {
    this.isCluster = isCluster;
    if (!isCluster) return;
    // ioredis exposes nodes() only on cluster clients; ARDM tests `client.nodes ?`
    hide(this, 'nodes', () => this.nodeClients);
    if (nodes) {
      this.nodeClients = nodes.map(n => new RemoteClient({
        cid: this.cid, nid: n.nid, parent: this, options: n.options,
      }));
      this.nodeClients.forEach((n) => {
        n.status = 'ready';
        n.readyPromise = this.readyPromise;
      });
    }
  }

  serverEvent(event, args) {
    switch (event) {
      case 'ready': this.status = 'ready'; this.emit('ready'); break;
      case 'end':
      case 'close': this.status = 'end'; this.emit(event); break;
      case 'reconnecting': this.status = 'reconnecting'; this.emit('reconnecting', ...args); break;
      case 'nodes': this.setCluster(true, args[0]); break;
      case 'retryExhausted':
        !this.retryDisabled && this.emit('kvguiRetryExhausted');
        break;
      case 'error': {
        const err = new Error(args[0] && args[0].message);
        if (this.listenerCount('error')) this.emit('error', err);
        else console.warn('[kvrocks-gui] Unhandled error event:', err.message);
        break;
      }
      default: this.emit(event, ...args);
    }
  }

  // Core RPC for every Redis command.
  async cmd(method, args) {
    await this.readyPromise;
    let cb = null;
    if (typeof args[args.length - 1] === 'function') cb = args.pop();
    const skipLog = this.withoutLogging === true;
    this.withoutLogging = false;
    const start = performance.now();
    try {
      const reply = await transport.request({
        op: 'cmd', cid: this.cid, nid: this.nid, method, args,
      });
      if (reply.condition && !this.nid) this.condition = reply.condition;
      !skipLog && this.log(method, args, performance.now() - start);
      cb && cb(null, reply.result);
      return reply.result;
    } catch (e) {
      cb && cb(e);
      throw e;
    }
  }

  log(method, args, cost) {
    if (!commandLogger) return;
    let name = method.replace(/Buffer$/, '');
    let rest = args;
    if (name === 'call') {
      name = String(args[0]).toLowerCase();
      rest = [].concat(...args.slice(1).map(a => (Array.isArray(a) ? a : [a])));
    }
    rest = [].concat(...rest.map(a => (Array.isArray(a) ? a : [a]))).map(a => (a === undefined || a === null ? '' : a));
    commandLogger({
      time: new Date(), connectionName: this.options.connectionName, command: { name, args: rest }, cost,
    });
  }

  // --- streams (ioredis ScanStream compatible)
  scanStream(opts) { return new ScanStream(this, 'scan', undefined, opts); }

  scanBufferStream(opts) { return new ScanStream(this, 'scanBuffer', undefined, opts); }

  hscanStream(key, opts) { return new ScanStream(this, 'hscan', key, opts); }

  hscanBufferStream(key, opts) { return new ScanStream(this, 'hscanBuffer', key, opts); }

  sscanStream(key, opts) { return new ScanStream(this, 'sscan', key, opts); }

  sscanBufferStream(key, opts) { return new ScanStream(this, 'sscanBuffer', key, opts); }

  zscanStream(key, opts) { return new ScanStream(this, 'zscan', key, opts); }

  zscanBufferStream(key, opts) { return new ScanStream(this, 'zscanBuffer', key, opts); }

  // --- transactions: multi([[method, ...args], ...]).exec()/execBuffer()
  multi(commands = []) {
    const run = (buffer, cb) => this.readyPromise
      .then(() => transport.request({ op: 'multi', cid: this.cid, commands, buffer }))
      .then((r) => { cb && cb(null, r.result); return r.result; })
      .catch((e) => { if (cb) { cb(e); return undefined; } throw e; });
    return { exec: cb => run(false, cb), execBuffer: cb => run(true, cb) };
  }

  duplicate() {
    const dup = new RemoteClient({ cid: nextId('c'), options: this.options });
    dup.isCluster = this.isCluster;
    transport.clients.set(dup.cid, dup);
    dup.readyPromise = this.readyPromise
      .then(() => transport.request({ op: 'duplicate', cid: dup.cid, from: this.cid }))
      .then((info) => {
        dup.applyInfo(info);
        if (info.status === 'ready') dup.serverEvent('ready', []);
      })
      .catch((e) => dup.serverEvent('error', [{ message: e.message }]));
    return dup;
  }

  monitor() {
    const mid = nextId('m');
    const m = new Monitor(mid);
    transport.clients.set(mid, m);
    return this.readyPromise
      .then(() => transport.request({ op: 'monitor', cid: this.cid, mid }))
      .then(() => m);
  }

  // kvrocks-gui extension: keyspace summary computed on the server (see server/keyStats.mjs)
  kvguiKeyStats({ match = '*', limit = 200000, indexPattern = '' } = {}) {
    return this.readyPromise
      .then(() => transport.request({ op: 'keyStats', cid: this.cid, nid: this.nid, match, limit, indexPattern }))
      .then(reply => reply.result);
  }

  quit() { return this.disconnect(); }

  disconnect() {
    if (this.nid) return Promise.resolve('OK');
    this.status = 'end';
    transport.clients.delete(this.cid);
    return transport.request({ op: 'close', cid: this.cid }).then(() => 'OK').catch(() => 'OK');
  }
}

// Generate ioredis-style command methods (get, getBuffer, hset, ...)
const own = new Set(Object.getOwnPropertyNames(RemoteClient.prototype));
commandList.forEach((name) => {
  ['', 'Buffer'].forEach((suffix) => {
    const m = name + suffix;
    if (own.has(m) || name === 'monitor' || name === 'quit') return;
    RemoteClient.prototype[m] = function command(...args) { return this.cmd(m, args); };
  });
});
['call', 'callBuffer'].forEach((m) => {
  RemoteClient.prototype[m] = function call(...args) { return this.cmd(m, args); };
});

/**
 * Open a server-side connection. Resolves once the server has created the ioredis client
 * (after the SSH tunnel is up, for SSH configs); 'ready' follows as an event, like ioredis.
 */
export function connect({ host, port, auth, config, sshOptions }) {
  const client = new RemoteClient({ cid: nextId('c'), options: { connectionName: config.connectionName } });
  transport.clients.set(client.cid, client);
  const p = transport.request({
    op: 'connect', cid: client.cid, host, port, auth, config, sshOptions,
  }).then((info) => {
    client.applyInfo(info);
    if (info.status === 'ready') setTimeout(() => client.serverEvent('ready', []), 0);
    return client;
  }).catch((e) => {
    transport.clients.delete(client.cid);
    throw e;
  });
  client.readyPromise = p.then(() => undefined, () => undefined);
  return p;
}
