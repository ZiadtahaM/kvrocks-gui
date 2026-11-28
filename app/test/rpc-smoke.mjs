// Smoke test of the WebSocket RPC: node test/rpc-smoke.mjs [ws://127.0.0.1:8484/ws]
// Needs a running GUI server and kvrocks (KVROCKS_HOST / KVROCKS_PORT as seen from that server, default
// 127.0.0.1:10002). Works on an empty database: it writes a few kvgui:test:* keys and removes them.
import WebSocket from 'ws';
import { encode, decode } from '../server/codec.mjs';

const url = process.argv[2] || 'ws://127.0.0.1:8484/ws';
const ws = new WebSocket(url);
let n = 0;
const pending = new Map();
const events = [];
ws.on('message', (raw) => {
  const m = decode(JSON.parse(raw));
  if (m.event) { events.push(m.event); return; }
  const p = pending.get(m.id); pending.delete(m.id);
  m.ok ? p.resolve(m) : p.reject(new Error(m.error));
});
const rpc = msg => new Promise((resolve, reject) => {
  const id = `t${++n}`; pending.set(id, { resolve, reject });
  ws.send(JSON.stringify(encode({ ...msg, id })));
});
const show = v => JSON.stringify(v, (k, x) => (x && x.type === 'Buffer' ? Buffer.from(x.data).toString() : x)).slice(0, 160);
let failures = 0;
// expectError: the call must be rejected (allow-list, read-only mode)
const check = async (label, p, expectError = false) => {
  try {
    const r = await p;
    if (expectError) { failures++; console.log('FAIL', label, 'was not rejected'); } else console.log('ok  ', label, show(r.result));
  } catch (e) {
    if (expectError) console.log('ok  ', label, `rejected: ${e.message}`); else { failures++; console.log('FAIL', label, e.message); }
  }
};
const assert = (cond, label) => { if (!cond) failures++; console.log(cond ? 'ok  ' : 'FAIL', label); };

ws.on('open', async () => {
  const host = process.env.KVROCKS_HOST || '127.0.0.1';
  const port = Number(process.env.KVROCKS_PORT || 10002);
  await rpc({ op: 'connect', cid: 'c1', host, port, config: { connectionName: 'smoke' } });
  // fixture keys, one per type
  await rpc({ op: 'multi', cid: 'c1', commands: [
    ['set', 'kvgui:test:string', 'v'], ['hset', 'kvgui:test:hash', 'f', 'v'], ['sadd', 'kvgui:test:set', 'a', 'b'],
    ['zadd', 'kvgui:test:zset', '1', 'a', '2', 'b'], ['rpush', 'kvgui:test:list', 'a']] });
  await check('hgetall', rpc({ op: 'cmd', cid: 'c1', method: 'hgetall', args: ['last_updates'] }));
  await check('callBuffer hgetall', rpc({ op: 'cmd', cid: 'c1', method: 'callBuffer', args: ['hgetall', ['last_updates']] }));
  await check('scanBuffer', rpc({ op: 'cmd', cid: 'c1', method: 'scanBuffer', args: ['0', 'MATCH', 'index:*', 'COUNT', '50'] }));
  await check('multi', rpc({ op: 'multi', cid: 'c1', buffer: true, commands: [['callBuffer', 'set', 'kvgui:smoke', 'v'], ['callBuffer', 'get', 'kvgui:smoke'], ['callBuffer', 'del', 'kvgui:smoke']] }));
  await check('method allow-list', rpc({ op: 'cmd', cid: 'c1', method: 'defineCommand', args: [] }), true);
  await rpc({ op: 'connect', cid: 'ro', host, port, config: { connectionName: 'ro', connectionReadOnly: true } });
  await check('readonly get', rpc({ op: 'cmd', cid: 'ro', method: 'get', args: ['x'] }));
  await check('readonly set', rpc({ op: 'cmd', cid: 'ro', method: 'set', args: ['x', '1'] }), true);
  await check('readonly callBuffer del', rpc({ op: 'cmd', cid: 'ro', method: 'callBuffer', args: ['del', ['x']] }), true);
  await check('readonly config set', rpc({ op: 'cmd', cid: 'ro', method: 'call', args: ['config', 'set', 'slowlog-max-len', '1'] }), true);
  await check('readonly config get', rpc({ op: 'cmd', cid: 'ro', method: 'call', args: ['config', 'get', 'slowlog-max-len'] }));
  // key statistics (server-side scan), also allowed on read-only connections
  const ks = (await rpc({ op: 'keyStats', cid: 'ro', match: '*', limit: 5000 })).result;
  assert(ks.scanned > 0 && ks.patterns.length > 0 && typeof ks.byType === 'object', `keyStats (${ks.scanned} keys, ${ks.patterns.length} patterns)`);
  assert(Array.isArray(ks.indexes) && ks.indexMode === 'largest', 'keyStats sorted sets (no preset)');
  const ksp = (await rpc({ op: 'keyStats', cid: 'ro', match: 'kvgui:test:*', limit: 5000, indexPattern: '^kvgui:test:zset$' })).result;
  assert(ksp.indexMode === 'pattern' && ksp.indexes.length === 1 && ksp.indexes[0].size === 2, 'keyStats index pattern');
  await check('keyStats bad pattern', rpc({ op: 'keyStats', cid: 'ro', indexPattern: '(' }), true);

  // binary key + value round trip (not valid UTF-8)
  const bin = Buffer.from([0xff, 0x00, 0xfe, 0x80]);
  await rpc({ op: 'cmd', cid: 'c1', method: 'set', args: [bin, bin] });
  const back = (await rpc({ op: 'cmd', cid: 'c1', method: 'getBuffer', args: [bin] })).result;
  assert(Buffer.isBuffer(back) && back.equals(bin), 'binary round trip');
  await rpc({ op: 'cmd', cid: 'c1', method: 'del', args: [bin] });

  // MONITOR + pub/sub on a duplicated connection
  await rpc({ op: 'monitor', cid: 'c1', mid: 'm1' });
  await rpc({ op: 'duplicate', cid: 'sub', from: 'c1' });
  await new Promise(r => setTimeout(r, 300));
  await rpc({ op: 'cmd', cid: 'sub', method: 'callBuffer', args: ['subscribe', ['kvgui-chan']] });
  await rpc({ op: 'cmd', cid: 'c1', method: 'publish', args: ['kvgui-chan', 'hi'] });
  await new Promise(r => setTimeout(r, 500));
  assert(events.includes('monitor'), 'monitor events');
  assert(events.includes('message'), 'pub/sub message');
  await rpc({ op: 'close', cid: 'm1' });
  await rpc({ op: 'cmd', cid: 'c1', method: 'del', args: ['kvgui:test:string', 'kvgui:test:hash', 'kvgui:test:set', 'kvgui:test:zset', 'kvgui:test:list'] });

  console.log(failures ? `${failures} failure(s)` : 'all passed');
  process.exitCode = failures ? 1 : 0;
  ws.close();
});
