// Built-in query set: works on any kvrocks (or Redis) database.
// Same format as the JSON presets: {name} is a parameter, {prev} the previous step's reply.
export default {
  name: 'General',
  description: 'Queries that work on any kvrocks database.',
  params: [
    { name: 'pattern', label: 'Key pattern', default: '*' },
    { name: 'key', label: 'Key', from: ['randomkey'] },
    { name: 'type', label: 'Type', default: 'zset', options: ['string', 'hash', 'list', 'set', 'zset', 'stream'] },
    { name: 'hash', label: 'A hash', from: ['scan', '0', 'type', 'hash', 'count', '1000'] },
    { name: 'set', label: 'A set', from: ['scan', '0', 'type', 'set', 'count', '1000'] },
    { name: 'zset', label: 'A sorted set', from: ['scan', '0', 'type', 'zset', 'count', '1000'] },
  ],
  queries: [
    // ------------------------------------------------------------------ keys
    { group: 'Keys', title: 'Find keys by pattern',
      desc: 'SCAN is incremental: repeat with the returned cursor until it is 0. Never use KEYS on a large database.',
      steps: [['SCAN', '0', 'MATCH', '{pattern}', 'COUNT', '200']] },
    { group: 'Keys', title: 'Keys of one type',
      desc: 'SCAN with TYPE filters on the server.',
      steps: [['SCAN', '0', 'MATCH', '{pattern}', 'TYPE', '{type}', 'COUNT', '1000']] },
    { group: 'Keys', title: 'Type, size and TTL of a key',
      desc: 'MEMORY USAGE is an estimate; TTL -1 means no expiry.',
      steps: [['TYPE', '{key}'], ['MEMORY', 'USAGE', '{key}'], ['TTL', '{key}']] },
    { group: 'Keys', title: 'Key count',
      desc: 'kvrocks keeps an estimate; `DBSIZE SCAN` recounts it in the background.',
      steps: [['DBSIZE'], ['INFO', 'keyspace']] },
    { group: 'Keys', title: 'A random key',
      steps: [['RANDOMKEY'], ['TYPE', '{prev}']] },

    // ------------------------------------------------------------------ data types
    { group: 'Reading data', title: 'Fields of a hash',
      steps: [['HLEN', '{hash}'], ['HSCAN', '{hash}', '0', 'COUNT', '100']] },
    { group: 'Reading data', title: 'Members of a set',
      steps: [['SCARD', '{set}'], ['SSCAN', '{set}', '0', 'COUNT', '100']] },
    { group: 'Reading data', title: 'Top of a sorted set',
      desc: 'Highest scores first.',
      steps: [['ZCARD', '{zset}'], ['ZREVRANGE', '{zset}', '0', '9', 'WITHSCORES']] },
    { group: 'Reading data', title: 'Score range of a sorted set',
      desc: 'Lowest and highest member.',
      steps: [['ZRANGE', '{zset}', '0', '0', 'WITHSCORES'], ['ZRANGE', '{zset}', '-1', '-1', 'WITHSCORES']] },

    // ------------------------------------------------------------------ server
    { group: 'Server', title: 'Version and mode',
      steps: [['INFO', 'server']] },
    { group: 'Server', title: 'Disk and memory',
      desc: 'kvrocks stores data on disk (RocksDB); used_db_size is the size of the data.',
      steps: [['INFO', 'keyspace'], ['INFO', 'memory']] },
    { group: 'Server', title: 'Slow commands',
      steps: [['SLOWLOG', 'LEN'], ['SLOWLOG', 'GET', '10']] },
    { group: 'Server', title: 'Connected clients',
      steps: [['CLIENT', 'LIST']] },
    { group: 'Server', title: 'Configuration',
      desc: 'CONFIG GET takes a glob pattern.',
      steps: [['CONFIG', 'GET', 'rocksdb.*']] },
  ],
};
