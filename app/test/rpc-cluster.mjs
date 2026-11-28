// Cluster smoke test: node test/rpc-cluster.mjs [ws://127.0.0.1:8484/ws]
// Needs the demo cluster (demo/vulnerability-lookup: docker compose --profile cluster up -d) and a GUI server
// running on the host, since the cluster advertises 127.0.0.1:30001-30002. Works on an empty cluster.
import WebSocket from 'ws';
import { encode, decode } from '../server/codec.mjs';

const ws = new WebSocket(process.argv[2] || 'ws://127.0.0.1:8484/ws');
let n = 0;
const pending = new Map();
const events = [];
ws.on('message', (raw) => {
  const m = decode(JSON.parse(raw));
  if (m.event) { events.push([m.event, m.args]); return; }
  const p = pending.get(m.id); pending.delete(m.id);
  m.ok ? p.resolve(m) : p.reject(new Error(m.error));
});
const rpc = msg => new Promise((resolve, reject) => {
  const id = `t${++n}`; pending.set(id, { resolve, reject });
  ws.send(JSON.stringify(encode({ ...msg, id })));
});
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const assert = (cond, label) => { if (!cond) failures++; console.log(cond ? 'ok  ' : 'FAIL', label); };

ws.on('open', async () => {
  try {
    const info = await rpc({ op: 'connect', cid: 'k', host: '127.0.0.1', port: 30001, config: { connectionName: 'cluster', cluster: true } });
    console.log('isCluster:', info.isCluster, 'nodes at connect:', JSON.stringify(info.nodes));
    await wait(1500);
    const nodesEv = events.filter(e => e[0] === 'nodes').pop();
    const nodes = nodesEv ? nodesEv[1][0] : [];
    assert(info.isCluster && nodes.length === 2, `two cluster nodes: ${nodes.map(x => x.nid).join(', ')}`);
    // fixture keys spread over both shards (different hash slots)
    const keys = Array.from({ length: 20 }, (x, i) => `kvgui:test:cluster:${i}`);
    for (const k of keys) await rpc({ op: 'cmd', cid: 'k', method: 'set', args: [k, k] });
    let total = 0;
    for (const node of nodes) {
      let cursor = '0'; let count = 0;
      do {
        const r = (await rpc({ op: 'cmd', cid: 'k', nid: node.nid, method: 'scanBuffer', args: [cursor, 'COUNT', '1000'] })).result;
        cursor = r[0].toString(); count += r[1].length;
      } while (cursor !== '0');
      console.log(`  ${node.nid}: ${count} keys`); total += count;
    }
    assert(total >= keys.length, `per-node scans see all keys (${total})`);
    const back = await Promise.all(keys.map(k => rpc({ op: 'cmd', cid: 'k', method: 'get', args: [k] }).then(r => r.result)));
    assert(back.every((v, i) => v === keys[i]), 'routed GET on every key');
    const stats = (await rpc({ op: 'keyStats', cid: 'k', match: 'kvgui:test:cluster:*', limit: 5000 })).result;
    assert(stats.scanned === keys.length && stats.nodes.length === 2, `keyStats over both nodes (${stats.scanned} keys)`);
    const version = (await rpc({ op: 'cmd', cid: 'k', nid: nodes[1].nid, method: 'call', args: ['clusterx', 'version'] })).result;
    assert(Number(version) >= 1, `clusterx version on node 2: ${version}`);
    for (const k of keys) await rpc({ op: 'cmd', cid: 'k', method: 'del', args: [k] });
  } catch (e) {
    failures++;
    console.log('FAIL', e.message);
  }
  console.log(failures ? `${failures} failure(s)` : 'all passed');
  process.exitCode = failures ? 1 : 0;
  ws.close();
});
