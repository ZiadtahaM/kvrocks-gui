// Sample queries over Vulnerability-Lookup's kvrocks layout.
// Each step is a command as a token list. {name} is replaced by a parameter, {prev} by the
// previous step's reply (first element when it is a list).

// Parameters and how their defaults are picked from the data
export const PARAMS = [
  { name: 'source', label: 'Source', fixed: 'cvelistv5',
    options: ['cvelistv5', 'github', 'pysec', 'fkie_nvd', 'csaf_cisco', 'jvndb', 'cnvd', 'certfr_avis'] },
  { name: 'cve', label: 'CVE id', from: ['zrevrange', 'index:cvelistv5', '0', '0'] },
  { name: 'nvd', label: 'NVD record', from: ['zrevrange', 'index:fkie_nvd', '0', '0'] },
  { name: 'ghsa', label: 'GitHub advisory', from: ['zrevrange', 'index:github', '0', '0'] },
  { name: 'epss_cve', label: 'CVE with EPSS', from: ['zrevrange', 'index:epss:score', '0', '0'] },
  { name: 'vendor', label: 'Vendor', from: ['zrevrange', 'vendors:ranking:cvelistv5', '0', '0'] },
  { name: 'product', label: 'Product', from: ['srandmember', '{vendor}:products'] },
  { name: 'assigner', label: 'CNA', from: ['zrevrange', 'assigners:ranking:cvelistv5', '0', '0'] },
  { name: 'cwe', label: 'CWE', from: ['zrevrange', 'cwe:ranking', '0', '0'] },
  { name: 'days', label: 'Days', fixed: '7' },
  { name: 'year', label: 'Year', fixed: () => String(new Date().getUTCFullYear()) },
  { name: 'month', label: 'Month', fixed: () => new Date().toISOString().slice(0, 7) },
];

// values computed from the parameters
export function derived(p) {
  return { since: String(Math.floor(Date.now() / 1000) - (Number(p.days) || 7) * 86400) };
}

export const QUERIES = [
  // ------------------------------------------------------------------ time
  { group: 'Latest and time windows', title: 'Latest records, all sources',
    desc: '`index` holds every record id scored by its last-modified time (Unix seconds).',
    steps: [['ZREVRANGE', 'index', '0', '9', 'WITHSCORES']] },
  { group: 'Latest and time windows', title: 'Latest records of one source',
    desc: 'Each feeder keeps its own `index:<source>`.',
    steps: [['ZREVRANGE', 'index:{source}', '0', '9', 'WITHSCORES']] },
  { group: 'Latest and time windows', title: 'Published in the last {days} days',
    desc: 'Range query on the publication-time index; `{since}` is now minus {days} days.',
    steps: [['ZCOUNT', 'index:{source}:published', '{since}', '+inf'],
      ['ZREVRANGEBYSCORE', 'index:{source}:published', '+inf', '{since}', 'WITHSCORES', 'LIMIT', '0', '20']] },
  { group: 'Latest and time windows', title: 'Reserved, not yet published',
    desc: 'CVE ids in RESERVED state, newest first.',
    steps: [['ZREVRANGE', 'index:reserved', '0', '9', 'WITHSCORES']] },
  { group: 'Latest and time windows', title: 'Records per source',
    desc: 'ZCARD of each source index.',
    steps: ['cvelistv5', 'github', 'pysec', 'fkie_nvd', 'csaf_cisco', 'jvndb', 'cnvd', 'certfr_avis']
      .map(s => ['ZCARD', `index:${s}`]) },
  { group: 'Latest and time windows', title: 'When each source was last updated',
    steps: [['HGETALL', 'last_updates']] },

  // ------------------------------------------------------------------ one record
  { group: 'One vulnerability', title: 'Get a record',
    desc: 'Records are plain strings holding the JSON exactly as the source publishes it.',
    steps: [['GET', '{cve}']] },
  { group: 'One vulnerability', title: 'An NVD record',
    desc: 'NVD (FKIE mirror) records are stored with an `fkie_` prefix, so they do not overwrite the CVE record of the same id.',
    steps: [['GET', '{nvd}'], ['SMEMBERS', '{nvd}:link']] },
  { group: 'One vulnerability', title: 'Related ids, CWE and CNA',
    desc: 'Small sets next to each record.',
    steps: [['SMEMBERS', '{cve}:link'], ['SMEMBERS', '{cve}:cwe'], ['SMEMBERS', '{cve}:assigner']] },
  { group: 'One vulnerability', title: 'GitHub advisory and its aliases',
    steps: [['SMEMBERS', '{ghsa}:link'], ['GET', '{ghsa}']] },
  { group: 'One vulnerability', title: 'Last modified and published',
    desc: 'Scores of the record in the indexes (Unix seconds).',
    steps: [['ZSCORE', 'index', '{cve}'], ['ZSCORE', 'index:published', '{cve}']] },
  { group: 'One vulnerability', title: 'EPSS score through the meta hash',
    desc: '`<cve>:meta` points to an `epss:<uuid>` hash: two lookups.',
    steps: [['HGET', '{epss_cve}:meta', 'epss'], ['HGETALL', 'epss:{prev}']] },

  // ------------------------------------------------------------------ vendors
  { group: 'Vendors, products and CNAs', title: 'Top vendors',
    desc: 'Ranking zset: vendor → number of records.',
    steps: [['ZREVRANGE', 'vendors:ranking:cvelistv5', '0', '9', 'WITHSCORES']] },
  { group: 'Vendors, products and CNAs', title: 'Products of a vendor',
    steps: [['SCARD', '{vendor}:products'], ['SMEMBERS', '{vendor}:products']] },
  { group: 'Vendors, products and CNAs', title: 'Records for a vendor and product',
    steps: [['SMEMBERS', '{vendor}:{product}:vulnerabilities']] },
  { group: 'Vendors, products and CNAs', title: 'How many vendors, products and CNAs',
    steps: [['SCARD', 'vendors'], ['SCARD', 'products'], ['SCARD', 'assigners']] },
  { group: 'Vendors, products and CNAs', title: 'Top CNAs in {year}',
    steps: [['ZREVRANGE', 'assigners:ranking:cvelistv5:{year}', '0', '9', 'WITHSCORES']] },
  { group: 'Vendors, products and CNAs', title: 'Records assigned by a CNA',
    steps: [['SCARD', 'assigner:{assigner}:vulnerabilities'], ['SRANDMEMBER', 'assigner:{assigner}:vulnerabilities', '10']] },

  // ------------------------------------------------------------------ weaknesses
  { group: 'Weaknesses and scores', title: 'Top CWEs, all time and this month',
    steps: [['ZREVRANGE', 'cwe:ranking', '0', '9', 'WITHSCORES'],
      ['ZREVRANGE', 'cwe:ranking:cvelistv5:{month}', '0', '9', 'WITHSCORES']] },
  { group: 'Weaknesses and scores', title: 'Records with a CWE',
    steps: [['SCARD', 'cwe:{cwe}:vulnerabilities'], ['SRANDMEMBER', 'cwe:{cwe}:vulnerabilities', '10']] },
  { group: 'Weaknesses and scores', title: 'Highest CVSS and how many are critical',
    desc: '`index:<source>:cvss` scores each record by its highest CVSS base score.',
    steps: [['ZCOUNT', 'index:{source}:cvss', '9', '+inf'], ['ZREVRANGE', 'index:{source}:cvss', '0', '9', 'WITHSCORES']] },
  { group: 'Weaknesses and scores', title: 'Highest EPSS probability',
    steps: [['ZREVRANGE', 'index:epss:score', '0', '9', 'WITHSCORES']] },
  { group: 'Weaknesses and scores', title: 'EPSS above 10 %',
    steps: [['ZRANGEBYSCORE', 'index:epss:score', '0.1', '+inf', 'WITHSCORES']] },

  // ------------------------------------------------------------------ combining
  { group: 'Combining indexes', title: "A vendor's records with a given CWE",
    desc: 'Set intersection of the vendor and CWE indexes.',
    steps: [['SINTER', '{vendor}:vulnerabilities', 'cwe:{cwe}:vulnerabilities']] },
  { group: 'Combining indexes', title: "A CNA's records with a given CWE",
    steps: [['SINTERCARD', '2', 'assigner:{assigner}:vulnerabilities', 'cwe:{cwe}:vulnerabilities'],
      ['SINTER', 'assigner:{assigner}:vulnerabilities', 'cwe:{cwe}:vulnerabilities']] },
  { group: 'Combining indexes', title: 'CVEs with an EPSS score, ranked by CVSS',
    desc: 'ZINTER keeps members present in both zsets; WEIGHTS 1 0 keeps only the CVSS score.',
    steps: [['ZINTER', '2', 'index:cvelistv5:cvss', 'index:epss:score', 'WEIGHTS', '1', '0', 'WITHSCORES']] },
  { group: 'Combining indexes', title: 'Published counters for {source}',
    desc: 'The counters behind `/api/stats`: total, this year, this month.',
    steps: [['MGET', 'published:count:{source}', 'published:count:{source}:{year}', 'published:count:{source}:{month}']] },

  // ------------------------------------------------------------------ kvrocks
  { group: 'Keys and kvrocks', title: 'Find keys by pattern',
    desc: 'SCAN is incremental: repeat with the returned cursor until it is 0.',
    steps: [['SCAN', '0', 'MATCH', 'ghsa-*', 'COUNT', '200']] },
  { group: 'Keys and kvrocks', title: 'Search ids inside an index',
    desc: 'ZSCAN with MATCH filters the members of one sorted set.',
    steps: [['ZSCAN', 'index:{source}', '0', 'MATCH', '*-2026-1*', 'COUNT', '500']] },
  { group: 'Keys and kvrocks', title: 'Type, size and TTL of a key',
    steps: [['TYPE', '{cve}'], ['STRLEN', '{cve}'], ['MEMORY', 'USAGE', '{cve}'], ['TTL', '{cve}']] },
  { group: 'Keys and kvrocks', title: 'Key count',
    desc: 'kvrocks keeps an estimate; `DBSIZE SCAN` recounts it in the background.',
    steps: [['DBSIZE'], ['INFO', 'keyspace']] },
];

// quote a token for display (redis-cli style)
export function showToken(t) {
  return /[\s"']/.test(t) || t === '' ? `"${t.replace(/"/g, '\\"')}"` : t;
}
