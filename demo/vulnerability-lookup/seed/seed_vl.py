#!/usr/bin/env python3
"""Seed kvrocks with real Vulnerability-Lookup records, laid out with its key schema.

Records come from the public Vulnerability-Lookup API (vulnerability.circl.lu) and
are written with the same keys the upstream feeders write
(vulnerabilitylookup/feeders/{cvelistv5,github,osv_parser,epss}.py and docs/architecture.md):

  <id>                                 string  raw JSON record (lowercase id)
  <id>:link                            set     cross-references (aliases)
  <id>:cwe / <id>:assigner             set
  <cve>:meta + epss:<uuid>             hash    EPSS score, indirected through a UUID
  index / index:<source>               zset    id -> last modified timestamp
  index[:<source>]:published|reserved|rejected   zset id -> event timestamp
  index[:<source>]:state:<state>       zset    current state
  index:<source>:cvss / index:epss:score         zset  score-ordered
  vendors, products, <vendor>:products, <vendor>:vulnerabilities,
  <vendor>:<product>:vulnerabilities, product:<product>:vulnerabilities   sets
  assigners, assigner:<a>:vulnerabilities, assignerOrgId:<uuid>:vulnerabilities
  cwe:index, cwe:<CWE>:vulnerabilities, cwe:ranking:<source>[:<period>]
  <state>:count:<source>[:<period>]    string  counters per year (YYYY) and month (YYYY-MM)
  vendors:ranking:<source>[:<period>], assigners:ranking:<source>[:<period>]  zset
  last_updates                         hash    per-source update marker
  stats:sources                        set

Usage:  python seed_vl.py [--host 127.0.0.1] [--port 10002] [--per-source 100] [--flush]
        python seed_vl.py --cluster --port 30001 --flush     # the optional demo cluster
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
import uuid
from datetime import datetime, timezone

import redis

API = "https://vulnerability.circl.lu/api"
SOURCES = ["cvelistv5", "github", "pysec", "fkie_nvd", "csaf_cisco", "jvndb", "cnvd", "certfr_avis"]
UA = "kvrocks-gui-seeder/1.0"


def fetch(path: str):
    req = urllib.request.Request(f"{API}{path}", headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def parse_dt(value) -> datetime | None:
    if not value:
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, timezone.utc)
    v = str(value).replace("Z", "+00:00")
    for candidate in (v, v[:19], v[:10]):
        try:
            dt = datetime.fromisoformat(candidate)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def periods(dt: datetime) -> list[str]:
    return [dt.strftime("%Y"), dt.strftime("%Y-%m")]


def record_id(rec: dict) -> str | None:
    if "cveMetadata" in rec:
        return rec["cveMetadata"].get("cveId")
    if "document" in rec:  # CSAF
        return rec["document"].get("tracking", {}).get("id")
    return (rec.get("id") or rec.get("sec:identifier") or rec.get("number") or rec.get("reference")
            or (rec.get("cve") or {}).get("id") or rec.get("_id"))


def cvss_cve5(rec: dict) -> float | None:
    scores = []
    containers = rec.get("containers", {})
    for c in [containers.get("cna", {}), *containers.get("adp", [])]:
        for m in c.get("metrics", []):
            for k, v in m.items():
                if k.startswith("cvss") and isinstance(v, dict) and "baseScore" in v:
                    scores.append(float(v["baseScore"]))
    return max(scores) if scores else None


def cwes_cve5(rec: dict) -> set[str]:
    out = set()
    for pt in rec.get("containers", {}).get("cna", {}).get("problemTypes", []):
        for d in pt.get("descriptions", []):
            cid = d.get("cweId")
            if cid and cid.upper().startswith("CWE-"):
                out.add(cid.upper())
    return out


def vendor_products_cve5(rec: dict) -> set[tuple[str, str]]:
    out = set()
    containers = rec.get("containers", {})
    for c in [containers.get("cna", {}), *containers.get("adp", [])]:
        for a in c.get("affected", []):
            v, p = (a.get("vendor") or "").strip().lower(), (a.get("product") or "").strip().lower()
            if v and p and v != "n/a" and p != "n/a":
                out.add((v, p))
    return out


class Seeder:
    def __init__(self, r: redis.Redis):
        self.r = r
        self.cves: set[str] = set()

    def index_record(self, source: str, rec: dict) -> bool:
        rid = record_id(rec)
        if not rid:
            return False
        vid = rid.lower()
        if source == "fkie_nvd":  # fkie_nvd.py keys NVD records apart from CVE 5 ones
            vid = f"fkie_{vid}"
        p = self.r.pipeline(transaction=False)
        p.set(vid, json.dumps(rec))
        p.sadd(f"imported:seen:{source}", vid)

        updated = published = reserved = rejected = None
        state = None
        cwes: set[str] = set()
        aliases: set[str] = set()
        cvss = None

        if "cveMetadata" in rec:  # CVE JSON 5 (cvelistv5)
            meta = rec["cveMetadata"]
            updated = parse_dt(meta.get("dateUpdated") or meta.get("datePublished") or meta.get("dateReserved"))
            published, reserved, rejected = (parse_dt(meta.get(k)) for k in ("datePublished", "dateReserved", "dateRejected"))
            state = (meta.get("state") or "").lower() or None
            cvss, cwes = cvss_cve5(rec), cwes_cve5(rec)
            if org := (meta.get("assignerOrgId") or "").strip().lower():
                p.sadd(f"assignerOrgId:{org}:vulnerabilities", vid)
            if a := (meta.get("assignerShortName") or "").strip().lower():
                p.sadd("assigners", a)
                p.sadd(f"assigner:{a}:vulnerabilities", vid)
                p.sadd(f"assigner:{a}:vulnerabilities:counted", vid)
                p.sadd(f"{vid}:assigner", a)
                if published:
                    for k in [f"assigners:ranking:{source}"] + [f"assigners:ranking:{source}:{x}" for x in periods(published)]:
                        p.zincrby(k, 1, a)
            for adp in rec.get("containers", {}).get("adp", []):
                if s := (adp.get("providerMetadata", {}).get("shortName") or "").strip().lower():
                    p.sadd(f"adp:shortName:{s}", vid)
            for vendor, product in vendor_products_cve5(rec):
                p.sadd("vendors", vendor)
                p.sadd(f"{vendor}:products", product)
                p.sadd("products", product)
                p.sadd(f"product:{product}:vulnerabilities", vid)
                p.sadd(f"{vendor}:vulnerabilities", vid)
                p.sadd(f"{vendor}:{product}:vulnerabilities", vid)
                p.sadd(f"{vendor}:vulnerabilities:counted", vid)
                if published:
                    for k in [f"vendors:ranking:{source}"] + [f"vendors:ranking:{source}:{x}" for x in periods(published)]:
                        p.zincrby(k, 1, vendor)
            self.cves.add(vid)
        elif "document" in rec:  # CSAF
            tr = rec["document"].get("tracking", {})
            updated = parse_dt(tr.get("current_release_date"))
            published = parse_dt(tr.get("initial_release_date"))
            for v in rec.get("vulnerabilities", []):
                if c := v.get("cve"):
                    aliases.add(c.lower())
                if (cw := v.get("cwe", {}).get("id")):
                    cwes.add(cw.upper())
        elif "sec:identifier" in rec:  # JVNDB (RSS/RDF)
            updated = parse_dt(rec.get("dcterms:modified"))
            published = parse_dt(rec.get("dcterms:issued"))
            refs = rec.get("sec:references") or []
            for ref in refs if isinstance(refs, list) else [refs]:
                if isinstance(ref, dict) and ref.get("@source") == "CVE" and ref.get("@id"):
                    aliases.add(ref["@id"].lower())
            cpes = rec.get("sec:cpe") or []
            for cpe in cpes if isinstance(cpes, list) else [cpes]:
                v, pr = (cpe.get("@vendor") or "").strip().lower(), (cpe.get("@product") or "").strip().lower()
                if v and pr:
                    p.sadd("vendors", v); p.sadd(f"{v}:products", pr)
                    p.sadd(f"{v}:vulnerabilities", vid); p.sadd(f"{v}:{pr}:vulnerabilities", vid)
            try:
                p.zadd(f"index:{source}:cvss", {vid: float((rec.get("sec:cvss") or {}).get("@score"))})
            except (TypeError, ValueError, AttributeError):
                pass
        elif "reference" in rec and "revisions" in rec:  # CERT-FR
            updated = parse_dt(rec.get("last_revision_date"))
            published = parse_dt(rec.get("initial_release_date"))
            aliases |= {c["name"].lower() for c in rec.get("cves", []) if c.get("name")}
        elif "number" in rec and "cves" in rec:  # CNVD
            updated = published = parse_dt(rec.get("openTime") or rec.get("submitTime"))
            cves = (rec.get("cves") or {}).get("cve") or []
            for c in cves if isinstance(cves, list) else [cves]:
                if isinstance(c, dict) and c.get("cveNumber"):
                    aliases.add(c["cveNumber"].lower())
        else:  # OSV / GHSA / NVD 2.0 / generic
            if "cve" in rec and isinstance(rec["cve"], dict):  # NVD API 2.0 shape
                c = rec["cve"]
                updated, published = parse_dt(c.get("lastModified")), parse_dt(c.get("published"))
                for w in c.get("weaknesses", []):
                    for d in w.get("description", []):
                        if str(d.get("value", "")).startswith("CWE-"):
                            cwes.add(d["value"])
            else:
                updated = parse_dt(rec.get("modified") or rec.get("updated") or rec.get("published"))
                published = parse_dt(rec.get("published"))
                aliases |= {a.lower() for a in rec.get("aliases", []) or [] if isinstance(a, str)}
                cwes |= {c.upper() for c in (rec.get("database_specific") or {}).get("cwe_ids", []) or []}
                if rec.get("withdrawn"):
                    state = "rejected"
            if vid.startswith("cve-"):
                self.cves.add(vid)
            self.cves |= {a for a in aliases if a.startswith("cve-")}

        updated = updated or published or datetime.now(timezone.utc)
        p.zadd(f"index:{source}", {vid: updated.timestamp()})
        p.zadd("index", {vid: updated.timestamp()})
        for name, dt in (("published", published), ("reserved", reserved), ("rejected", rejected)):
            if dt:
                p.zadd(f"index:{source}:{name}", {vid: dt.timestamp()})
                p.zadd(f"index:{name}", {vid: dt.timestamp()})
                p.incr(f"{name}:count:{source}")
                for x in periods(dt):
                    p.incr(f"{name}:count:{source}:{x}")
        if state in ("published", "reserved", "rejected"):
            p.zadd(f"index:{source}:state:{state}", {vid: 0})
            p.zadd(f"index:state:{state}", {vid: 0})
        if cvss is not None:
            p.zadd(f"index:{source}:cvss", {vid: cvss})
        for a in aliases - {vid}:
            p.sadd(f"{vid}:link", a)
            p.sadd(f"{a}:link", vid)
        for cw in cwes:
            p.sadd(f"cwe:{cw}:vulnerabilities", vid)
            p.sadd("cwe:index", cw)
            p.sadd(f"{vid}:cwe", cw)
            p.zincrby(f"cwe:ranking:{source}", 1, cw)
            p.zincrby("cwe:ranking", 1, cw)
            if published:
                for x in periods(published):
                    p.zincrby(f"cwe:ranking:{source}:{x}", 1, cw)
        p.execute()
        return True

    def seed_source(self, source: str, n: int) -> int:
        try:
            records = fetch(f"/vulnerability/last/{source}/{n}")
        except Exception as e:  # source may be absent on the public instance
            print(f"  ! {source}: {e}", file=sys.stderr)
            return 0
        if isinstance(records, dict):
            records = records.get("data") or records.get("results") or []
        count = sum(self.index_record(source, rec) for rec in records if isinstance(rec, dict))
        self.r.hset("last_updates", source, datetime.now(timezone.utc).isoformat())
        self.r.sadd("stats:sources", source)
        return count

    def seed_epss(self, limit: int) -> int:
        done = 0
        for cve in sorted(self.cves)[:limit]:
            try:
                data = fetch(f"/epss/{cve.upper()}")
            except Exception:
                continue
            rows = data.get("data") if isinstance(data, dict) else None
            if not rows:
                continue
            row = rows[0]
            meta_uuid = (self.r.hget(f"{cve}:meta", "epss") or b"").decode() or str(uuid.uuid4())
            self.r.hset(f"{cve}:meta", "epss", meta_uuid)
            self.r.hset(f"epss:{meta_uuid}", mapping={"cve": cve.upper(), "epss": str(row.get("epss", "")),
                                                      "percentile": str(row.get("percentile", "")),
                                                      "date": str(row.get("date", ""))})
            self.r.zadd("index:epss", {meta_uuid: time.time()})
            try:
                self.r.zadd("index:epss:score", {cve: float(row.get("epss"))})
            except (TypeError, ValueError):
                pass
            done += 1
        if done:
            self.r.hset("last_updates", "epss", datetime.now(timezone.utc).isoformat())
        return done


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=10002)
    ap.add_argument("--password", default=None)
    ap.add_argument("--per-source", type=int, default=100)
    ap.add_argument("--epss", type=int, default=150, help="max CVEs to enrich with EPSS")
    ap.add_argument("--sources", nargs="*", default=SOURCES)
    ap.add_argument("--flush", action="store_true", help="FLUSHDB before seeding")
    ap.add_argument("--cluster", action="store_true", help="target a kvrocks cluster (e.g. --port 30001)")
    args = ap.parse_args()

    if args.cluster:
        r = redis.RedisCluster(host=args.host, port=args.port, password=args.password)
    else:
        r = redis.Redis(host=args.host, port=args.port, password=args.password)
    r.ping()
    if args.flush:
        r.flushdb()
    s = Seeder(r)
    for src in args.sources:
        print(f"{src:>14}: {s.seed_source(src, args.per_source)} records")
    print(f"{'epss':>14}: {s.seed_epss(args.epss)} scores")
    print(f"done, dbsize={r.dbsize()}")


if __name__ == "__main__":
    main()
