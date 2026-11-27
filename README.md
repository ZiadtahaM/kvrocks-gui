# Kvrocks GUI

A web GUI for querying and administering [Apache Kvrocks](https://kvrocks.apache.org/) 2.17,
preloaded with data laid out the way [Vulnerability-Lookup](https://github.com/vulnerability-lookup/vulnerability-lookup)
stores it.

The UI is a fork of [Another Redis Desktop Manager](https://github.com/qishibo/AnotherRedisDesktopManager)
(ARDM, MIT): its Electron app has been turned into a browser app backed by a small Node server, and
kvrocks-specific views have been added.

## Quick start

Everything in Docker:

```powershell
docker compose up -d --build
```

```powershell
docker compose --profile seed run --rm seed
```

Then open http://127.0.0.1:8484 and click **kvrocks (Vulnerability-Lookup)**.

Optional two-shard kvrocks cluster (seed it with `seed_vl.py --cluster --port 30001`, see below):

```powershell
docker compose --profile cluster up -d
```

Running the GUI from source instead (Node 20+):

```powershell
docker compose up -d kvrocks
```

```powershell
cd app; npm install; npm run build; npm start
```

`npm run dev` runs the server and a hot-reloading UI on http://localhost:9988.

## What's in the box

| Path | What |
|---|---|
| `docker-compose.yml` | kvrocks 2.17.0 with the image's stock configuration on port 10002 (Vulnerability-Lookup's port), the GUI on 8484, optional cluster and seed profiles |
| `kvrocks/cluster/init.sh` | Pushes the demo cluster topology with `CLUSTERX SETNODEID/SETNODES` (kvrocks has no gossip) |
| `seed/seed_vl.py` | Loads real records from the public Vulnerability-Lookup API using its key schema |
| `app/` | The GUI: ARDM's Vue 2 UI + `server/` (Node) |

### GUI features

From ARDM: key tree by `:` prefix, SCAN with patterns, viewers/editors for string (JSON, msgpack, protobuf,
PHP/Java/pickle serialization, hex…), hash, list, set, zset and stream, TTLs, console with
autocomplete/history, MULTI, pub/sub and MONITOR, command log, slow log, memory analysis, batch delete,
key import/export, read-only connections, SSH tunnels, TLS, Sentinel, cluster.

Added for kvrocks:

- **Kvrocks admin tab** (database icon next to a connection):
  - **Overview** with version/mode, storage (DB size, disk %, sequence) and activity. Maintenance buttons:
    `DBSIZE SCAN` recount, `COMPACT`, `BGSAVE` backup, `FLUSHBACKUP`.
  - **RocksDB**: every `INFO rocksdb` metric as a table with one column per column family.
  - **Namespaces**: list (tokens masked), add, change token, delete. kvrocks only allows namespaces when
    `requirepass` is set; the tab explains this when it isn't. Browse a namespace by connecting with its token
    as the password.
  - **Config**: `CONFIG GET *` with filter, inline `CONFIG SET`, `CONFIG REWRITE`.
  - **Cluster**: `CLUSTERX VERSION`, `CLUSTER INFO`, node/slot table; per-node selector in cluster mode.
- **Key statistics** (bar-chart icon next to a connection): one server-side pass over the keyspace (SCAN, TYPE and
  size of each key, pipelined) summarised as:
  - **Indexes**: every `index` / `index:*` sorted set with member count, score range (shown as dates for
    timestamps) and top member;
  - **Key patterns**: keys grouped by name shape (`cve-*`, `cve-*:link`, `*:products`, `cwe:CWE-*:vulnerabilities`…)
    with key count, type, total members, an example, and what the key holds in Vulnerability-Lookup;
  - **Largest collections**.
  It takes a MATCH pattern, a key limit (default 200,000) and, in cluster mode, a node. About 1 s for the sample data.
- **Sample queries** (magnifier icon): 31 ready-to-run queries over the Vulnerability-Lookup layout, grouped into
  latest/time windows, one vulnerability, vendors/products/CNAs, weaknesses and scores, combining indexes
  (SINTER, ZINTER), and kvrocks basics. Parameters (CVE, advisory, vendor, product, CNA, CWE, days…) are filled in
  from your data and can be edited; results show ids as links that open the key. Defined in `app/src/web/sampleQueries.js`.
- **Status page** shows kvrocks version/mode and RocksDB storage instead of Redis memory. Key statistics have a
  **Recount (DBSIZE SCAN)** button and the last count time: kvrocks only keeps an estimate, so counts read 0
  after a bulk load until a recount.

## Sample data: Vulnerability-Lookup's layout

`seed/seed_vl.py` pulls the latest N records per source from `https://vulnerability.circl.lu/api`
(cvelistv5, github, pysec, fkie_nvd, csaf_cisco, jvndb, cnvd, certfr_avis, plus EPSS) and writes
them with the same keys as the upstream feeders (`vulnerabilitylookup/feeders/*.py`, `docs/architecture.md`):

| Key | Type | Content |
|---|---|---|
| `cve-2026-1234`, `ghsa-…`, `pysec-…`, `fkie_cve-…`, `jvndb-…` | string | Raw JSON record, lowercase id (NVD records are prefixed `fkie_`) |
| `<id>:link` | set | Related ids (aliases, CVEs referenced by advisories) |
| `<id>:cwe`, `<id>:assigner` | set | CWE ids / CNA short name |
| `<cve>:meta` → `epss:<uuid>` | hash → hash | EPSS score through a meta UUID |
| `index`, `index:<source>` | zset | id → last-modified timestamp |
| `index[:<source>]:published\|reserved\|rejected` | zset | id → event timestamp |
| `index[:<source>]:state:<state>` | zset | Records currently in that state |
| `index:<source>:cvss`, `index:epss:score` | zset | id → max CVSS base score / EPSS probability |
| `vendors`, `products`, `<vendor>:products`, `<vendor>:<product>:vulnerabilities`, `product:<p>:vulnerabilities` | set | Vendor/product browse indexes |
| `assigners`, `assigner:<a>:vulnerabilities`, `assignerOrgId:<uuid>:vulnerabilities` | set | CNA indexes |
| `cwe:index`, `cwe:<CWE>:vulnerabilities`, `cwe:ranking[:<source>[:<period>]]` | set / zset | CWE indexes and rankings |
| `<state>:count:<source>[:YYYY\|:YYYY-MM]` | string | Counters behind `/api/stats` |
| `vendors:ranking:<source>[:<period>]`, `assigners:ranking:<source>[:<period>]` | zset | Rankings |
| `last_updates` | hash | Per-source update marker |

Options: `--per-source N`, `--sources a b`, `--epss N`, `--flush`, `--cluster`, `--host/--port/--password`.
Locally: `cd seed; python -m venv .venv; .venv\Scripts\pip install -r requirements.txt; .venv\Scripts\python seed_vl.py --flush`.

This is a sample for exploring the schema, not a mirror: Vulnerability-Lookup's prepared statistics
(`stats:*` scorecards, KEV tables) and its PostgreSQL/Valkey parts are not reproduced.

## How the web port works

ARDM ran ioredis inside Electron's renderer. A browser cannot open TCP sockets, so:

- `app/server/index.mjs` (Express + `ws`) serves `dist/` and owns all ioredis clients. One WebSocket per
  browser tab carries RPC calls; connections close when the tab does.
- `app/src/web/remoteRedis.js` is a stand-in for ioredis with the surface ARDM uses: every command and its
  `*Buffer` variant, `call/callBuffer`, scan streams with pause/resume, `multi`, `duplicate`, `monitor`,
  cluster `nodes()`, events, `options/condition/status`. Binary keys and values survive the hop (Buffers are
  base64-tagged on the wire).
- `app/server/redisFactory.mjs` is ARDM's connection code (cluster, Sentinel, SSH, TLS) moved server-side.
- `electron`, `fs`, `readline` and `child_process` are webpack aliases to browser shims in `app/src/web/`.
  File pickers upload the file into the browser; TLS certs and SSH keys are sent to the server as uploads.

### Security notes

- The server listens on `127.0.0.1` by default (`KVGUI_HOST` to change). It can reach anything its host can,
  so expose it only behind authentication: set `KVGUI_PASSWORD` (HTTP basic auth, user `KVGUI_USER`, default `admin`).
- WebSocket upgrades must be same-origin (`KVGUI_ALLOWED_ORIGINS` to add more), which blocks other websites
  from driving the proxy through your browser.
- Read-only connections are enforced on the server. Besides ARDM's write commands they also refuse
  `FLUSHDB/ALL`, `CONFIG SET/REWRITE`, `NAMESPACE ADD/SET/DEL`, `COMPACT`, `CLUSTERX SET*` and similar.
- The UI can only call Redis commands known to ioredis, not arbitrary client methods.
- Reading certificate/key files from the server's disk is off unless `KVGUI_ALLOW_SERVER_FILES=1`.
- TLS: with a CA file the server certificate is verified (and the hostname, when an SNI name is set). Without a
  CA, verification stays off as in ARDM, so self-signed setups still connect.
- ARDM's *custom formatters* run a shell command per value. That would run commands on the server for anyone
  who can reach it, so it is disabled in this fork.

### Environment variables

| Variable | Default | |
|---|---|---|
| `KVGUI_HOST` / `KVGUI_PORT` | `127.0.0.1` / `8484` | Listen address |
| `KVGUI_PASSWORD`, `KVGUI_USER` | empty / `admin` | Basic auth (on when a password is set) |
| `KVGUI_DEFAULT_CONNECTIONS` | kvrocks at `KVROCKS_HOST:KVROCKS_PORT` (`127.0.0.1:10002`) | JSON list added on first launch |
| `KVGUI_ALLOWED_ORIGINS` | empty | Extra origins allowed to open the WebSocket |
| `KVGUI_ALLOW_SERVER_FILES` | off | Allow TLS/SSH file paths on the server's disk |

## Tests

With the server and kvrocks running:

```powershell
node app/test/rpc-smoke.mjs
```

```powershell
node app/test/rpc-cluster.mjs
```

The first covers commands, binary replies, MULTI, the method allow-list, read-only enforcement and key statistics. The second
covers cluster routing and per-node scans.

## License

MIT, see `LICENSE`. `app/` is derived from Another Redis Desktop Manager (MIT); its notice is kept in `app/LICENSE`.

## Credits

- UI: Another Redis Desktop Manager by qishibo, MIT; see `app/LICENSE` and `NOTICE.md`
- Data model: Vulnerability-Lookup (CIRCL); the seed script re-implements its key layout and copies none of its code
- Apache Kvrocks: Apache-2.0
