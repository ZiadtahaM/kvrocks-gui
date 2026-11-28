# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-28

First public release.

### Added
- Browser version of Another Redis Desktop Manager: Node server (Express + WebSocket) owning the ioredis
  connections, the Vue 2 UI talking to it over an RPC. Key browser and editors, console, pub/sub, MONITOR,
  slow log, memory analysis, import/export, SSH tunnels, TLS, Sentinel, cluster.
- Kvrocks admin tab: storage and activity overview, maintenance (recount, compact, backup), RocksDB metrics,
  namespaces, config, cluster topology.
- Key statistics tab: server-side scan grouped into key patterns, sorted sets / indexes, largest collections.
- Sample queries tab with a built-in General set and dataset presets loaded at runtime (`KVGUI_PRESETS_DIR`).
- Security: localhost by default, optional basic auth, same-origin WebSocket, server-side read-only mode and
  command allow-list; ARDM's shell-based custom formatters disabled.
- Vulnerability-Lookup demo: kvrocks with sample data and indexes, seed script, query preset, 2-shard cluster.
- Docker image, published to `ghcr.io/chkalyvas/kvrocks-gui`.
- CI: lint, build, smoke and cluster tests against kvrocks, image build.

[Unreleased]: https://github.com/chkalyvas/kvrocks-gui/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/chkalyvas/kvrocks-gui/releases/tag/v0.1.0
