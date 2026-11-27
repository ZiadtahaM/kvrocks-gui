#!/bin/sh
# Assigns topology to the two-shard demo cluster (kvrocks has no gossip: a controller,
# or this script, pushes the layout with CLUSTERX). Idempotent.
set -e
N1=kvrockscluster00000000000000000000000001
N2=kvrockscluster00000000000000000000000002
# Clients (ioredis, redis-py) reach the nodes through the published host ports.
ADVERTISE=${ADVERTISE_HOST:-127.0.0.1}
TOPO="$N1 $ADVERTISE 30001 master - 0-8191
$N2 $ADVERTISE 30002 master - 8192-16383"

redis-cli -h kvrocks-c1 -p 30001 clusterx setnodeid $N1
redis-cli -h kvrocks-c2 -p 30002 clusterx setnodeid $N2
redis-cli -h kvrocks-c1 -p 30001 clusterx setnodes "$TOPO" 1 force
redis-cli -h kvrocks-c2 -p 30002 clusterx setnodes "$TOPO" 1 force
redis-cli -h kvrocks-c1 -p 30001 cluster info | head -3
