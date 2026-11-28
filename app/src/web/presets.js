// Dataset presets: sample queries and key descriptions for a known key layout.
//
// The GUI ships with one built-in set (general kvrocks queries, below in genericQueries.js).
// More come from JSON files in the server's presets directory (KVGUI_PRESETS_DIR, served at
// api/presets), for example demo/vulnerability-lookup/presets/vulnerability-lookup.json.
// A preset is used for a connection when every key in its "detect" list exists there.
import GENERIC from './genericQueries';

let cache;

function compile(p) {
  const re = (s) => {
    try { return s ? new RegExp(s) : null; } catch (e) { return null; }
  };
  return {
    ...p,
    params: p.params || [],
    queries: (p.queries || []).map((q, i) => ({ ...q, id: `${p.name}#${i}` })),
    describeRules: (p.describe || []).map(([s, text]) => [re(s), text]).filter(r => r[0]),
    keyRe: re(p.keyPattern),
    dateScoreRe: re(p.dateScoreKeys),
  };
}

export const GENERIC_PRESET = compile(GENERIC);

export function loadPresets() {
  if (!cache) {
    cache = fetch('api/presets')
      .then(r => (r.ok ? r.json() : []))
      .then(list => (Array.isArray(list) ? list.filter(p => p && p.name).map(compile) : []))
      .catch(() => []);
  }
  return cache;
}

// [{ preset, detected }] for every preset from the server, detected ones first
export async function detectPresets(client) {
  const presets = await loadPresets();
  const out = await Promise.all(presets.map(async (preset) => {
    const keys = preset.detect || [];
    if (!keys.length) return { preset, detected: false };
    try {
      // one EXISTS per key: keys may live in different cluster slots
      const found = await Promise.all(keys.map(k => client.call('exists', k)));
      return { preset, detected: found.every(n => Number(n) > 0) };
    } catch (e) {
      return { preset, detected: false };
    }
  }));
  return out.sort((a, b) => b.detected - a.detected);
}

export function describeKey(preset, pattern) {
  if (!preset) return '';
  const rule = preset.describeRules.find(([re]) => re.test(pattern));
  return rule ? rule[1] : '';
}

// values every query can use besides its own parameters
export function builtins(params = {}) {
  const now = new Date();
  return {
    currentYear: String(now.getUTCFullYear()),
    currentMonth: now.toISOString().slice(0, 7),
    since: String(Math.floor(now.getTime() / 1000) - (Number(params.days) || 7) * 86400),
  };
}

// quote a token for display (redis-cli style)
export function showToken(t) {
  return /[\s"']/.test(t) || t === '' ? `"${t.replace(/"/g, '\\"')}"` : t;
}
