# Kvrocks GUI

[![CI](https://github.com/chkalyvas/kvrocks-gui/actions/workflows/ci.yml/badge.svg)](https://github.com/chkalyvas/kvrocks-gui/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chkalyvas/kvrocks-gui)](https://github.com/chkalyvas/kvrocks-gui/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/chkalyvas/kvrocks-gui/badge)](https://scorecard.dev/viewer/?uri=github.com/chkalyvas/kvrocks-gui)

A web GUI for querying and administering [Apache Kvrocks](https://kvrocks.apache.org/) (tested with 2.17).
It runs in the browser, backed by a small Node server, and works with any kvrocks or Redis server.

The UI is a fork of [Another Redis Desktop Manager](https://github.com/qishibo/AnotherRedisDesktopManager)
(ARDM, MIT): its Electron app has been turned into a browser app, and kvrocks-specific views have been added
(admin, key statistics, sample queries).

The repository has two parts:

| Folder | What |
|---|---|
| [`app/`](app) | **The GUI**, standalone. Point it at your own kvrocks. |
| [`demo/vulnerability-lookup/`](demo/vulnerability-lookup) | **A demo**: kvrocks preloaded with sample data and indexes in the key layout of [Vulnerability-Lookup](https://github.com/vulnerability-lookup/vulnerability-lookup), plus a preset of 31 queries for it and an optional cluster. |

![Key statistics: indexes of the Vulnerability-Lookup demo](docs/screenshots/key-statistics.png)

## Screenshots

All taken on the Vulnerability-Lookup demo.

| | |
|---|---|
| ![Sample queries](docs/screenshots/sample-queries.png) **Sample queries** with parameters filled in from the data | ![Key patterns](docs/screenshots/key-patterns.png) **Key patterns**: keys grouped by name shape, with what each holds |
| ![Key editor](docs/screenshots/key-browser.png) **Key browser and editor** (a CVE record as JSON) | ![Kvrocks admin](docs/screenshots/kvrocks-admin.png) **Kvrocks admin**: storage, RocksDB, namespaces, config, cluster |

## Quick start: the GUI on its own

With the published image, for a kvrocks running on this machine (port 6666):

```powershell
docker run -d --name kvrocks-gui -p 127.0.0.1:8484:8484 --add-host host.docker.internal:host-gateway -e KVROCKS_HOST=host.docker.internal ghcr.io/chkalyvas/kvrocks-gui:latest
```

Or build it yourself with Docker Compose:

```powershell
docker compose up -d --build
```

Open http://127.0.0.1:8484. Another server: set `KVROCKS_HOST` / `KVROCKS_PORT` before starting, or add
connections in the UI.

From source (Node 20+):

```powershell
cd app; npm install; npm run build; npm start
```

`npm run dev` runs the server and a hot-reloading UI on http://localhost:9988.

## Quick start: the Vulnerability-Lookup demo

Kvrocks on port 10002 (the port Vulnerability-Lookup uses) with sample records and all their indexes, and the GUI
with the Vulnerability-Lookup query preset:

```powershell
cd demo/vulnerability-lookup
```

```powershell
docker compose up -d --build
```

```powershell
docker compose --profile seed run --rm seed
```

Open http://127.0.0.1:8484 and click **kvrocks (Vulnerability-Lookup)**. The seed step downloads the latest records
from the public Vulnerability-Lookup API and builds the indexes; no data is stored in this repository. See the
[demo README](demo/vulnerability-lookup/README.md) for the key layout, the seed options and the cluster.

The two compose files both use port 8484: stop one before starting the other.

## Features

From ARDM: key tree by `:` prefix, SCAN with patterns, viewers/editors for string (JSON, msgpack, protobuf,
PHP/Java/pickle serialization, hex…), hash, list, set, zset and stream, TTLs, console with
autocomplete/history, MULTI, pub/sub and MONITOR, command log, slow log, memory analysis, batch delete,
key import/export, read-only connections, SSH tunnels, TLS, Sentinel, cluster.

Added for kvrocks (icons next to each connection):

- **Kvrocks admin** (database icon):
  - **Overview** with version/mode, storage (DB size, disk %, sequence) and activity. Maintenance buttons:
    `DBSIZE SCAN` recount, `COMPACT`, `BGSAVE` backup, `FLUSHBACKUP`.
  - **RocksDB**: every `INFO rocksdb` metric as a table with one column per column family.
  - **Namespaces**: list (tokens masked), add, change token, delete. kvrocks only allows namespaces when
    `requirepass` is set; the tab explains this when it isn't.
  - **Config**: `CONFIG GET *` with filter, inline `CONFIG SET`, `CONFIG REWRITE`.
  - **Cluster**: `CLUSTERX VERSION`, `CLUSTER INFO`, node/slot table; per-node selector in cluster mode.
- **Key statistics** (bar-chart icon): one server-side pass over the keyspace (SCAN, TYPE and size of each key,
  pipelined), summarised as:
  - **Sorted sets**: the largest ones with member count, score range (dates for timestamps) and top member. With a
    dataset preset this becomes its **Indexes** list (the 26 `index*` sorted sets in the demo);
  - **Key patterns**: keys grouped by name shape (`cve-*`, `cve-*:link`, `*:products`…) with key count, type, total
    members and an example; a preset adds what each pattern holds;
  - **Largest collections**.

  It takes a MATCH pattern, a key limit (default 200,000) and, in cluster mode, a node.
- **Sample queries** (magnifier icon): ready-to-run queries with editable parameters filled in from your data. The
  built-in **General** set covers keys, reading hashes/sets/sorted sets and server state; presets add sets for
  known layouts. Results show keys as links that open them.
- **Status page** shows kvrocks version/mode and RocksDB storage instead of Redis memory, with a
  **Recount (DBSIZE SCAN)** button: kvrocks only keeps an estimate of the key count.

### Dataset presets

A preset is a JSON file with sample queries, key descriptions and an index pattern for a known key layout. The
GUI loads presets from `app/presets/` (or `KVGUI_PRESETS_DIR`) and uses one for a connection when all of its
`detect` keys exist there. The format is described in [`app/presets/README.md`](app/presets/README.md); the
demo's [`vulnerability-lookup.json`](demo/vulnerability-lookup/presets/vulnerability-lookup.json) is a full example.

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
| `KVROCKS_HOST` / `KVROCKS_PORT` / `KVROCKS_NAME` | `127.0.0.1` / `6666` / `kvrocks` | Connection offered on first launch |
| `KVGUI_DEFAULT_CONNECTIONS` | empty | JSON list of connections offered on first launch (replaces the one above) |
| `KVGUI_PRESETS_DIR` | `app/presets` | Folder of dataset preset JSON files |
| `KVGUI_ALLOWED_ORIGINS` | empty | Extra origins allowed to open the WebSocket |
| `KVGUI_ALLOW_SERVER_FILES` | off | Allow TLS/SSH file paths on the server's disk |

## Tests

With the demo running (kvrocks on 10002, cluster profile for the second test):

```powershell
node app/test/rpc-smoke.mjs
```

```powershell
node app/test/rpc-cluster.mjs
```

The first covers commands, binary replies, MULTI, the method allow-list, read-only enforcement and key statistics.
The second covers cluster routing and per-node scans; it needs a GUI server started on the host (`npm start`),
since it connects to the cluster's published ports.

## Project status and contributing

Early public release (0.x): see [ROADMAP.md](ROADMAP.md) for the plan towards a production version, including
the move off Vue 2, and [CHANGELOG.md](CHANGELOG.md) for releases. Contributions are welcome: read
[CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture overview](docs/ARCHITECTURE.md); issues labelled
[good first issue](https://github.com/chkalyvas/kvrocks-gui/labels/good%20first%20issue) are a good start. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## AI assistance

Much of the code and documentation in this fork was written with the help of an AI assistant (Claude, by
Anthropic) and reviewed, tested and directed by the maintainer. Commits with AI help carry a `Co-Authored-By` line.

## License

MIT, see `LICENSE`. `app/` is derived from Another Redis Desktop Manager (MIT); its notice is kept in `app/LICENSE`.

## Credits

- UI: Another Redis Desktop Manager by qishibo, MIT; see `app/LICENSE` and `NOTICE.md`
- Demo data model: Vulnerability-Lookup (CIRCL); the seed script re-implements its key layout and copies none of its code
- Apache Kvrocks: Apache-2.0
