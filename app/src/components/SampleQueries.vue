<template>
<div class="sample-queries">
  <!-- parameters -->
  <div class="sq-params">
    <div class="sq-param">
      <label>Query set</label>
      <el-select v-model="setName" size="mini" @change="selectSet">
        <el-option v-for="s in sets" :key="s.preset.name" :value="s.preset.name"
          :label="s.detected ? `${s.preset.name} (detected)` : s.preset.name"></el-option>
      </el-select>
    </div>
    <div v-for="p in current.params" :key="p.name" class="sq-param">
      <label>{{ p.label }}</label>
      <el-select v-if="p.options" v-model="params[p.name]" size="mini" filterable allow-create>
        <el-option v-for="o in p.options" :key="o" :value="o" :label="o"></el-option>
      </el-select>
      <el-input v-else v-model="params[p.name]" size="mini"></el-input>
    </div>
    <div v-if="current.params.some(p => p.from)" class="sq-param sq-param-btn">
      <el-button size="mini" icon="el-icon-refresh" :loading="loadingParams" title="Pick values from the data again" @click="loadParams">From data</el-button>
    </div>
  </div>

  <div class="sq-toolbar">
    <el-input v-model="filter" size="mini" placeholder="Filter queries" clearable class="sq-filter"></el-input>
    <span class="sq-help">{{ current.description }} Values above are filled in from your data; change them and run any query. Clicking a key in a result opens it.</span>
  </div>

  <el-alert v-if="currentSet && currentSet.preset !== generic && !currentSet.detected" type="warning" show-icon :closable="false" class="sq-alert"
    :title="`The keys this query set expects (${(current.detect || []).join(', ')}) are not in this database. ${current.missingHint || ''}`"></el-alert>

  <div v-for="g in groups" :key="g.name" class="sq-group">
    <h3 class="sq-group-title">{{ g.name }}</h3>
    <div class="sq-grid">
      <div v-for="q in g.queries" :key="q.id" class="sq-card">
        <div class="sq-card-head">
          <span class="sq-title">{{ fill(q.title) }}</span>
          <span class="sq-spacer"></span>
          <el-button size="mini" type="text" icon="el-icon-document-copy" title="Copy commands" @click="copy(q)"></el-button>
          <el-button size="mini" type="primary" plain icon="el-icon-caret-right" :loading="state[q.id] && state[q.id].running" @click="run(q)">Run</el-button>
        </div>
        <div v-if="q.desc" class="sq-desc">
          <template v-for="(part, i) in descParts(q.desc)">
            <code v-if="i % 2" :key="i">{{ part }}</code><span v-else :key="i">{{ part }}</span>
          </template>
        </div>
        <div v-for="(step, si) in q.steps" :key="si" class="sq-step">
          <pre class="sq-cmd">&gt; {{ commandText(step, q, si) }}</pre>
          <div v-if="resultOf(q, si)" class="sq-result">
            <div v-if="resultOf(q, si).error" class="sq-error">{{ resultOf(q, si).error }}</div>
            <template v-else>
              <!-- pairs: WITHSCORES, HGETALL -->
              <table v-if="resultOf(q, si).view === 'pairs'" class="sq-table">
                <tr v-for="(row, ri) in resultOf(q, si).rows" :key="ri">
                  <td><a v-if="isKey(row[0], resultOf(q, si))" class="sq-key" @click="openKey(row[0])">{{ row[0] }}</a><span v-else>{{ row[0] }}</span></td>
                  <td class="sq-num">{{ formatScore(row[1], q, si) }}</td>
                </tr>
              </table>
              <!-- list -->
              <div v-else-if="resultOf(q, si).view === 'list'" class="sq-list">
                <span v-if="resultOf(q, si).cursor !== undefined" class="sq-cursor">cursor {{ resultOf(q, si).cursor }}</span>
                <a v-for="(item, ii) in resultOf(q, si).rows" :key="ii" class="sq-chip" :class="{ 'sq-chip-key': isKey(item, resultOf(q, si)) }"
                  @click="isKey(item, resultOf(q, si)) && openKey(item)">{{ item }}</a>
                <span v-if="!resultOf(q, si).rows.length" class="sq-muted">(empty)</span>
              </div>
              <pre v-else-if="resultOf(q, si).view === 'text'" class="sq-text">{{ resultOf(q, si).text }}</pre>
              <span v-else class="sq-scalar">{{ resultOf(q, si).text }}</span>
              <span v-if="resultOf(q, si).more" class="sq-muted"> … {{ resultOf(q, si).more }} more</span>
            </template>
          </div>
        </div>
        <div v-if="state[q.id] && state[q.id].ms !== undefined" class="sq-time">{{ state[q.id].ms }} ms</div>
      </div>
    </div>
  </div>
</div>
</template>

<script type="text/javascript">
import { GENERIC_PRESET, detectPresets, builtins, showToken } from '@/web/presets';

const MAX_ROWS = 200;
// commands whose reply lists key names
const KEY_LISTS = ['SCAN', 'KEYS', 'RANDOMKEY'];

export default {
  props: ['client', 'hotKeyScope'],
  data() {
    return {
      generic: GENERIC_PRESET,
      sets: [{ preset: GENERIC_PRESET, detected: true }],
      setName: GENERIC_PRESET.name,
      params: this.defaults(GENERIC_PRESET),
      state: {}, // id -> { running, ms, results: [] }
      filter: '',
      loadingParams: false,
    };
  },
  computed: {
    currentSet() {
      return this.sets.find(s => s.preset.name === this.setName);
    },
    current() {
      return this.currentSet ? this.currentSet.preset : GENERIC_PRESET;
    },
    values() {
      return { ...builtins(this.params), ...this.params };
    },
    groups() {
      const f = this.filter.toLowerCase();
      const out = [];
      this.current.queries.forEach((q) => {
        const text = `${q.group} ${q.title} ${q.desc || ''} ${q.steps.map(s => s.join(' ')).join(' ')}`.toLowerCase();
        if (f && !text.includes(f)) return;
        let g = out.find(x => x.name === q.group);
        if (!g) out.push(g = { name: q.group, queries: [] });
        g.queries.push(q);
      });
      return out;
    },
  },
  methods: {
    defaults(preset) {
      const params = {};
      const b = builtins();
      preset.params.forEach((p) => {
        params[p.name] = String(p.default || '').replace(/\{(\w+)\}/g, (m, n) => (b[n] !== undefined ? b[n] : m));
      });
      return params;
    },
    selectSet() {
      this.params = this.defaults(this.current);
      this.state = {};
      this.loadParams();
    },
    fill(text, prev) {
      return text.replace(/\{(\w+)\}/g, (m, name) => {
        if (name === 'prev') return prev === undefined ? m : String(prev);
        return this.values[name] !== undefined ? this.values[name] : m;
      });
    },
    tokens(step, prev) {
      return step.map(t => this.fill(t, prev));
    },
    commandText(step, q, si) {
      const st = this.state[q.id];
      const prev = st && st.results[si - 1] ? st.results[si - 1].prev : undefined;
      return this.tokens(step, prev).map(showToken).join(' ');
    },
    descParts(desc) {
      return this.fill(desc).split('`');
    },
    resultOf(q, si) {
      const st = this.state[q.id];
      return st && st.results[si];
    },
    async run(q) {
      const st = { running: true, results: [], ms: undefined };
      this.$set(this.state, q.id, st);
      const start = performance.now();
      let prev;
      for (const step of q.steps) {
        const args = this.tokens(step, prev);
        try {
          const reply = await this.client.call(...args);
          const shaped = this.shape(args, reply);
          shaped.prev = Array.isArray(reply) ? reply[0] : reply;
          st.results.push(shaped);
          prev = shaped.prev;
        } catch (e) {
          st.results.push({ error: e.message });
          break;
        }
      }
      st.ms = Math.round(performance.now() - start);
      st.running = false;
    },
    // turn a reply into something displayable
    shape(args, reply) {
      const cmd = args[0].toUpperCase();
      const str = v => (v === null || v === undefined ? '(nil)' : String(v));
      if (Array.isArray(reply)) {
        // SCAN / ZSCAN / SSCAN / HSCAN: [cursor, items]
        if (/SCAN$/.test(cmd) && reply.length === 2 && Array.isArray(reply[1])) {
          const pairs = cmd === 'ZSCAN' || cmd === 'HSCAN';
          const shaped = pairs ? this.pairs(reply[1]) : this.list(reply[1].map(str));
          shaped.cursor = reply[0];
          shaped.keys = cmd === 'SCAN';
          return shaped;
        }
        if (reply.length && reply.every(r => Array.isArray(r) && r.length === 2)) return this.limitRows({ view: 'pairs', rows: reply.map(r => r.map(str)) });
        const withScores = args.some(a => String(a).toUpperCase() === 'WITHSCORES');
        if ((withScores || cmd === 'HGETALL') && reply.length % 2 === 0) return this.pairs(reply.map(str));
        return { ...this.list(reply.map(str)), keys: KEY_LISTS.includes(cmd) };
      }
      if (reply && typeof reply === 'object') {
        return this.limitRows({ view: 'pairs', rows: Object.entries(reply).map(([k, v]) => [k, str(v)]) });
      }
      const text = str(reply);
      if (/^\s*[{[]/.test(text)) {
        try {
          const pretty = JSON.stringify(JSON.parse(text), null, 2);
          return { view: 'text', text: pretty.length > 20000 ? `${pretty.slice(0, 20000)}\n…` : pretty };
        } catch (e) { /* not JSON */ }
      }
      if (text.includes('\n')) return { view: 'text', text };
      if (cmd === 'RANDOMKEY' && reply !== null) return { view: 'list', rows: [text], keys: true };
      const n = Number(text);
      if (cmd === 'ZSCORE' && n > 1e9 && n < 1e10 && this.dateScores(args)) {
        return { view: 'scalar', text: `${text}  (${new Date(n * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC)` };
      }
      return { view: 'scalar', text };
    },
    pairs(flat) {
      const rows = [];
      for (let i = 0; i < flat.length; i += 2) rows.push([flat[i], flat[i + 1]]);
      return this.limitRows({ view: 'pairs', rows });
    },
    list(items) {
      return this.limitRows({ view: 'list', rows: items });
    },
    limitRows(shaped) {
      if (shaped.rows.length > MAX_ROWS) {
        shaped.more = shaped.rows.length - MAX_ROWS;
        shaped.rows = shaped.rows.slice(0, MAX_ROWS);
      }
      return shaped;
    },
    // the preset says which sorted sets are scored by Unix time
    dateScores(tokens) {
      const re = this.current.dateScoreRe;
      return !!re && tokens.slice(1).some(t => re.test(this.fill(String(t))));
    },
    formatScore(v, q, si) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 1e9 && n < 1e10 && this.dateScores(q.steps[si])) {
        return new Date(n * 1000).toISOString().replace('T', ' ').slice(0, 19);
      }
      if (Number.isFinite(n) && String(v).length > 8 && String(v).includes('.')) return String(Number(n.toFixed(5)));
      return v;
    },
    // key names: SCAN/RANDOMKEY replies, and values matching the preset's keyPattern (ids that are keys)
    isKey(v, result) {
      if (typeof v !== 'string') return false;
      if (result && result.keys) return true;
      return !!this.current.keyRe && this.current.keyRe.test(v);
    },
    openKey(key) {
      this.$bus.$emit('clickedKey', this.client, key, true);
    },
    copy(q) {
      const lines = q.steps.map((s, si) => this.commandText(s, q, si));
      navigator.clipboard.writeText(lines.join('\n')).then(() => this.$message.success('Copied'));
    },
    async loadParams() {
      const preset = this.current;
      this.loadingParams = true;
      try {
        for (const p of preset.params) {
          if (!p.from) continue;
          try {
            const reply = await this.client.call(...p.from.map(t => this.fill(t)));
            // SCAN replies are [cursor, keys]
            const list = Array.isArray(reply) && reply.length === 2 && Array.isArray(reply[1]) ? reply[1] : reply;
            const v = Array.isArray(list) ? list[0] : list;
            if (v !== null && v !== undefined && preset === this.current) this.params[p.name] = String(v);
          } catch (e) { /* leave it as it is */ }
        }
      } finally {
        this.loadingParams = false;
      }
    },
  },
  async mounted() {
    const found = await detectPresets(this.client);
    this.sets = [...found.filter(s => s.detected), { preset: GENERIC_PRESET, detected: true }, ...found.filter(s => !s.detected)];
    if (found.length && found[0].detected) {
      this.setName = found[0].preset.name;
      this.params = this.defaults(this.current);
    }
    this.loadParams();
  },
};
</script>

<style scoped>
.sample-queries { padding: 4px 8px; height: 100%; overflow: auto; }
.sq-params { display: flex; flex-wrap: wrap; gap: 6px 10px; padding: 8px; border: 1px solid rgba(128, 128, 128, .25); border-radius: 4px; margin-bottom: 8px; }
.sq-param { display: flex; flex-direction: column; width: 170px; }
.sq-param label { font-size: 11px; opacity: .7; margin-bottom: 2px; }
.sq-param-btn { justify-content: flex-end; width: auto; }
.sq-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.sq-filter { width: 260px; }
.sq-help, .sq-muted { font-size: 12px; opacity: .7; }
.sq-alert { margin-bottom: 8px; }
.sq-group-title { font-size: 14px; margin: 14px 0 6px; font-weight: 600; }
.sq-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(460px, 1fr)); gap: 10px; }
.sq-card { border: 1px solid rgba(128, 128, 128, .25); border-radius: 4px; padding: 8px 10px; min-width: 0; }
.sq-card-head { display: flex; align-items: center; gap: 4px; }
.sq-title { font-weight: 600; font-size: 13px; }
.sq-spacer { flex: 1; }
.sq-desc { font-size: 12px; opacity: .8; margin: 2px 0 6px; }
.sq-desc code { font-size: 11px; }
.sq-step { margin-top: 4px; }
.sq-cmd { margin: 0; padding: 4px 6px; font-size: 12px; background: rgba(128, 128, 128, .12); border-radius: 3px; white-space: pre-wrap; word-break: break-all; }
.sq-result { padding: 4px 6px; font-size: 12px; max-height: 260px; overflow: auto; border-left: 2px solid #409eff; margin: 2px 0 0 2px; }
.sq-error { color: #f56c6c; }
.sq-table { border-collapse: collapse; font-family: monospace; }
.sq-table td { padding: 1px 12px 1px 0; }
.sq-num { text-align: right; font-variant-numeric: tabular-nums; opacity: .85; }
.sq-list { display: flex; flex-wrap: wrap; gap: 4px; }
.sq-chip { font-family: monospace; padding: 0 5px; border-radius: 3px; background: rgba(128, 128, 128, .12); }
.sq-chip-key, .sq-key { cursor: pointer; color: #409eff; }
.sq-chip-key:hover, .sq-key:hover { text-decoration: underline; }
.sq-cursor { font-size: 11px; opacity: .7; margin-right: 6px; }
.sq-text { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 11px; }
.sq-scalar { font-family: monospace; }
.sq-time { text-align: right; font-size: 11px; opacity: .6; }
</style>

<style>
/* dark theme: these tabs only inherit text colour, which would stay black */
.dark-mode .sample-queries, .dark-mode .key-stats { color: #f3f3f4; }
.dark-mode .sample-queries code, .dark-mode .key-stats code { color: #f3f3f4; background: rgba(255, 255, 255, .08); }
</style>
