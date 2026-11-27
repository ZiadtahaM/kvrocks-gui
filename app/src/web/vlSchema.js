// What Vulnerability-Lookup's kvrocks keys hold, matched against the patterns
// produced by the key statistics scan (server/keyStats.mjs). First match wins.
const RECORD = '(cve|ghsa|pysec|fkie_cve|jvndb|cnvd|certfr|cisco|gsd|mal|rustsec|go|osv)-\\*';

const RULES = [
  [/^index$/, 'All records: id → last-modified time'],
  [/^index:(published|reserved|rejected)$/, 'All records in that event: id → event time'],
  [/^index:state:/, 'All records currently in that state'],
  [/^index:epss$/, 'EPSS meta UUIDs → import time'],
  [/^index:epss:score$/, 'CVE → EPSS probability'],
  [/^index:[^:]+:cvss$/, 'Source records: id → highest CVSS base score'],
  [/^index:[^:]+:(published|reserved|rejected)$/, 'Source records: id → event time'],
  [/^index:[^:]+:state:/, 'Source records currently in that state'],
  [/^index:[^:]+$/, 'Source records: id → last-modified time'],
  [new RegExp(`^${RECORD}$`), 'Vulnerability record (raw JSON)'],
  [new RegExp(`^${RECORD}:link$`), 'Related ids (aliases, referenced CVEs)'],
  [new RegExp(`^${RECORD}:cwe$`), 'CWE ids of the record'],
  [new RegExp(`^${RECORD}:assigner$`), 'CNA short name of the record'],
  [new RegExp(`^${RECORD}:meta$`), 'Pointers to metadata (field epss → epss:<uuid>)'],
  [/:link$/, 'Related ids (aliases, referenced CVEs)'],
  [/^epss:\*$/, 'EPSS score, percentile and date of one CVE'],
  [/^vendors$/, 'All vendor names'],
  [/^products$/, 'All product names'],
  [/^assigners$/, 'All CNA short names'],
  [/^\*:products$/, 'Products of a vendor'],
  [/^product:\*:vulnerabilities$/, 'Records affecting a product (any vendor)'],
  [/^assigner:\*:vulnerabilities$/, 'Records assigned by a CNA'],
  [/^assigner:\*:vulnerabilities:counted$/, 'Records already counted in the CNA rankings'],
  [/^assignerOrgId:\*:vulnerabilities$/, 'Records assigned by a CNA org UUID'],
  [/^cwe:index$/, 'All CWE ids seen'],
  [/^cwe:CWE-\*:vulnerabilities$/, 'Records with that CWE'],
  [/^cwe:ranking/, 'CWE → number of records (ranking)'],
  [/^vendors:ranking/, 'Vendor → number of records (ranking)'],
  [/^assigners:ranking/, 'CNA → number of records (ranking)'],
  [/^\*:vulnerabilities:counted$/, 'Records already counted in the vendor rankings'],
  [/^\*:\*:vulnerabilities$/, 'Records affecting vendor:product'],
  [/^[a-z]+:count:/, 'Counter behind /api/stats (state:count:source[:period])'],
  [/^imported:seen:/, 'Ids a feeder has already imported'],
  [/^adp:shortName:/, 'Records enriched by that ADP (CISA, Red Hat, …)'],
  [/^last_updates$/, 'Source → last feeder run'],
  [/^stats:sources$/, 'Sources with data'],
];

export function describePattern(pattern) {
  const rule = RULES.find(([re]) => re.test(pattern));
  return rule ? rule[1] : '';
}
