// Cluster smoke test: node test/rpc-cluster.mjs   (needs `docker compose --profile cluster up -d`)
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

ws.on('open', async () => {
  try {
    const info = await rpc({ op: 'connect', cid: 'k', host: '127.0.0.1', port: 30001, config: { connectionName: 'cluster', cluster: true } });
    console.log('isCluster:', info.isCluster, 'nodes at connect:', JSON.stringify(info.nodes));
    await wait(1500);
    const nodesEv = events.filter(e => e[0] === 'nodes').pop();
    const nodes = nodesEv ? nodesEv[1][0] : [];
    console.log('nodes after ready:', nodes.map(x => x.nid).join(', '));
    let total = 0;
    for (const node of nodes) {
      let cursor = '0'; let count = 0;
      do {
        const r = (await rpc({ op: 'cmd', cid: 'k', nid: node.nid, method: 'scanBuffer', args: [cursor, 'COUNT', '1000'] })).result;
        cursor = r[0].toString(); count += r[1].length;
      } while (cursor !== '0');
      console.log(`  ${node.nid}: ${count} keys`); total += count;
    }
    console.log('total keys:', total);
    const k = (await rpc({ op: 'cmd', cid: 'k', method: 'zrevrange', args: ['index:cvelistv5', '0', '0'] })).result[0];
    const rec = (await rpc({ op: 'cmd', cid: 'k', method: 'get', args: [k] })).result;
    console.log('routed GET', k, '->', String(rec).slice(0, 60));
    console.log('clusterx version on node 2:', (await rpc({ op: 'cmd', cid: 'k', nid: nodes[1].nid, method: 'call', args: ['clusterx', 'version'] })).result);
  } catch (e) {
    console.log('FAIL', e.message);
  }
  ws.close();
});
