# Notices

## Another Redis Desktop Manager

`app/` is derived from Another Redis Desktop Manager, https://github.com/qishibo/AnotherRedisDesktopManager,
at the commit recorded in `app/UPSTREAM_COMMIT`. Copyright (c) shibo. MIT License; the original license text
is kept in `app/LICENSE`.

Changes in this fork: Electron removed (browser build plus `app/server/`); `src/redisClient.js` replaced
with a WebSocket client (`src/web/`); browser shims for Electron/Node modules; the custom formatter viewer
disabled; protobuf and file inputs read browser uploads; kvrocks admin tab (`src/components/KvrocksAdmin.vue`); key statistics and sample query tabs with dataset presets;
kvrocks storage and key recount on the status page; packaging and update checks removed.

## Vulnerability-Lookup

The demo in `demo/vulnerability-lookup/` (`seed/seed_vl.py`, `presets/vulnerability-lookup.json`) re-implements the key layout of Vulnerability-Lookup,
https://github.com/vulnerability-lookup/vulnerability-lookup (CIRCL); it does not copy its code. Sample records are fetched from its public API at seed time.

## Apache Kvrocks

Run from the official `apache/kvrocks` image with its stock configuration. Apache License 2.0.
