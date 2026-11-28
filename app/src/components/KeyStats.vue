<template>
<div class="key-stats">
  <div class="ks-toolbar">
    <el-input v-model="match" size="mini" class="ks-match" placeholder="Key pattern" @keyup.enter.native="scan">
      <template slot="prepend">MATCH</template>
    </el-input>
    <el-input-number v-model="limit" size="mini" :min="1000" :max="2000000" :step="50000" controls-position="right" class="ks-limit"></el-input-number>
    <span class="ks-help">max keys</span>
    <el-select v-if="nodes.length > 1" v-model="nodeIndex" size="mini" class="ks-node">
      <el-option :value="-1" label="All nodes"></el-option>
      <el-option v-for="(n, i) in nodes" :key="i" :value="i" :label="`${n.options.host}:${n.options.port}`"></el-option>
    </el-select>
    <el-button size="mini" type="primary" icon="el-icon-refresh" :loading="loading" @click="scan">Scan</el-button>
    <span class="ks-spacer"></span>
    <span v-if="stats" class="ks-help">
      {{ stats.scanned.toLocaleString() }} keys scanned in {{ (stats.ms / 1000).toFixed(1) }} s
      <template v-if="stats.nodes.length > 1"> on {{ stats.nodes.length }} nodes</template>
    </span>
  </div>

  <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="ks-alert"></el-alert>
  <el-alert v-if="stats && stats.truncated" type="warning" show-icon :closable="false" class="ks-alert"
    :title="`Stopped at ${stats.limit.toLocaleString()} keys: the numbers below cover only part of the database. Raise the limit or narrow the pattern.`">
  </el-alert>

  <div v-if="!stats && loading" class="ks-empty">Scanning the keyspace (SCAN, TYPE and size of every key)…</div>

  <template v-if="stats">
    <!-- summary cards -->
    <div class="ks-cards">
      <div class="ks-card">
        <div class="ks-card-v">{{ stats.scanned.toLocaleString() }}</div>
        <div class="ks-card-k">keys</div>
      </div>
      <div class="ks-card">
        <div class="ks-card-v">{{ stats.patterns.length.toLocaleString() }}</div>
        <div class="ks-card-k">key patterns</div>
      </div>
      <div class="ks-card">
        <div class="ks-card-v">{{ stats.indexes.length }}</div>
        <div class="ks-card-k">{{ indexMode ? `${indexLabel.toLowerCase()} (sorted sets)` : 'largest sorted sets' }}</div>
      </div>
      <div class="ks-card ks-types">
        <div v-for="t in typeRows" :key="t.type" class="ks-type-row">
          <span class="ks-type-name">{{ t.type }}</span>
          <span class="ks-bar"><span class="ks-bar-fill" :style="{ width: `${t.pct}%` }"></span></span>
          <span class="ks-type-n">{{ t.count.toLocaleString() }}</span>
        </div>
      </div>
    </div>

    <el-tabs v-model="tab">
      <!-- ======================== indexes: sorted sets matching the preset's indexPattern, else the largest ones -->
      <el-tab-pane :label="`${indexMode ? indexLabel : 'Sorted sets'} (${stats.indexes.length})`" name="indexes">
        <p v-if="preset" class="ks-help">{{ preset.name }} layout detected: {{ preset.description }}</p>
        <p v-if="!stats.indexes.length" class="ks-help">No sorted set found{{ indexMode ? ` matching ${preset.indexPattern}` : '' }}.</p>
        <el-table v-else :data="stats.indexes" size="mini" border>
          <el-table-column :label="indexMode ? 'Index' : 'Sorted set'" min-width="230">
            <template slot-scope="{ row }"><a class="ks-key" @click="openKey(row.key)">{{ row.key }}</a></template>
          </el-table-column>
          <el-table-column prop="size" label="Members" width="100" align="right" sortable>
            <template slot-scope="{ row }">{{ row.size.toLocaleString() }}</template>
          </el-table-column>
          <el-table-column label="Score range" min-width="250">
            <template slot-scope="{ row }">{{ score(row.min) }} → {{ score(row.max) }}</template>
          </el-table-column>
          <el-table-column label="Top member" min-width="150">
            <template slot-scope="{ row }">
              <a v-if="row.newest" class="ks-key" @click="openKey(row.newest)">{{ row.newest }}</a>
            </template>
          </el-table-column>
          <el-table-column v-if="preset" label="Holds" min-width="260">
            <template slot-scope="{ row }"><span class="ks-desc">{{ describe(row.key) }}</span></template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- ======================== patterns -->
      <el-tab-pane :label="`Key patterns (${stats.patterns.length})`" name="patterns">
        <el-input v-model="patternFilter" size="mini" placeholder="Filter patterns" clearable class="ks-filter"></el-input>
        <el-table :data="patternRows" size="mini" border :default-sort="{ prop: 'count', order: 'descending' }">
          <el-table-column label="Pattern" min-width="230" sortable sort-by="pattern">
            <template slot-scope="{ row }"><code class="ks-pattern">{{ row.pattern }}</code></template>
          </el-table-column>
          <el-table-column prop="count" label="Keys" width="150" sortable>
            <template slot-scope="{ row }">
              <div class="ks-count">
                <span class="ks-bar"><span class="ks-bar-fill" :style="{ width: `${row.pct}%` }"></span></span>
                <span>{{ row.count.toLocaleString() }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="Type" width="110">
            <template slot-scope="{ row }">{{ Object.keys(row.types).join(', ') }}</template>
          </el-table-column>
          <el-table-column prop="members" label="Members" width="100" align="right" sortable>
            <template slot-scope="{ row }">{{ row.members ? row.members.toLocaleString() : '' }}</template>
          </el-table-column>
          <el-table-column label="Example" min-width="200">
            <template slot-scope="{ row }">
              <a class="ks-key" :title="row.samples.join('\n')" @click="openKey(row.samples[0])">{{ row.samples[0] }}</a>
            </template>
          </el-table-column>
          <el-table-column v-if="preset" label="Holds" min-width="240">
            <template slot-scope="{ row }"><span class="ks-desc">{{ row.desc }}</span></template>
          </el-table-column>
          <el-table-column width="46" align="center">
            <template slot-scope="{ row }">
              <el-button type="text" icon="el-icon-pie-chart" title="Memory analysis of this pattern" @click="analyse(row.pattern)"></el-button>
            </template>
          </el-table-column>
        </el-table>
        <p class="ks-help">Patterns are derived from the key names: id-like parts (numbers, dates, UUIDs, <code>word-123</code>) and parts
          with ten or more sibling values become <code>*</code>. Members is the total of HLEN / SCARD / ZCARD / LLEN / XLEN.</p>
      </el-tab-pane>

      <!-- ======================== largest -->
      <el-tab-pane label="Largest collections" name="largest">
        <el-table :data="stats.largest" size="mini" border>
          <el-table-column label="Key" min-width="300">
            <template slot-scope="{ row }"><a class="ks-key" @click="openKey(row.key)">{{ row.key }}</a></template>
          </el-table-column>
          <el-table-column prop="type" label="Type" width="90"></el-table-column>
          <el-table-column prop="size" label="Members" width="110" align="right">
            <template slot-scope="{ row }">{{ row.size.toLocaleString() }}</template>
          </el-table-column>
          <el-table-column v-if="preset" label="Holds" min-width="240">
            <template slot-scope="{ row }"><span class="ks-desc">{{ describe(patternOf[row.key] || row.key) }}</span></template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>
  </template>
</div>
</template>

<script type="text/javascript">
import { detectPresets, describeKey } from '@/web/presets';

export default {
  props: ['client', 'hotKeyScope'],
  data() {
    return {
      match: '*',
      limit: 200000,
      nodeIndex: -1,
      loading: false,
      error: '',
      stats: null,
      tab: 'indexes',
      patternFilter: '',
      preset: null, // detected dataset preset (key descriptions, index pattern)
    };
  },
  computed: {
    indexMode() {
      return !!(this.preset && this.preset.indexPattern);
    },
    indexLabel() {
      return (this.preset && this.preset.indexLabel) || 'Indexes';
    },
    nodes() {
      return this.client.nodes ? this.client.nodes('master') : [this.client];
    },
    typeRows() {
      const total = this.stats.scanned || 1;
      return Object.entries(this.stats.byType).sort((a, b) => b[1] - a[1])
        .map(([type, count]) => ({ type, count, pct: (count / total) * 100 }));
    },
    patternRows() {
      const total = this.stats.scanned || 1;
      const f = this.patternFilter.toLowerCase();
      return this.stats.patterns
        .map(p => ({ ...p, pct: (p.count / total) * 100, desc: describeKey(this.preset, p.pattern) }))
        .filter(p => !f || p.pattern.toLowerCase().includes(f) || p.desc.toLowerCase().includes(f));
    },
    // largest keys → their pattern, for descriptions
    patternOf() {
      const map = {};
      this.stats.patterns.forEach(p => p.largest && (map[p.largest.key] = p.pattern));
      return map;
    },
  },
  methods: {
    scan() {
      const target = this.nodeIndex >= 0 ? this.nodes[this.nodeIndex] : this.client;
      this.loading = true;
      this.error = '';
      target.kvguiKeyStats({ match: this.match || '*', limit: this.limit, indexPattern: this.indexMode ? this.preset.indexPattern : '' })
        .then((stats) => { this.stats = stats; })
        .catch((e) => { this.error = e.message; })
        .finally(() => { this.loading = false; });
    },
    describe(key) {
      return describeKey(this.preset, key);
    },
    // index scores are Unix timestamps, except CVSS/EPSS scores
    score(v) {
      if (v === null || v === undefined) return '-';
      if (v > 1e9 && v < 1e10) return new Date(v * 1000).toISOString().replace('T', ' ').slice(0, 19);
      return Number.isInteger(v) ? v : v.toFixed(4).replace(/0+$/, '');
    },
    openKey(key) {
      this.$bus.$emit('clickedKey', this.client, key, true);
    },
    analyse(pattern) {
      this.$bus.$emit('memoryAnalysis', this.client, this.client.options.connectionName, pattern);
    },
  },
  async mounted() {
    const found = await detectPresets(this.client);
    this.preset = found.length && found[0].detected ? found[0].preset : null;
    this.scan();
  },
};
</script>

<style scoped>
.key-stats { padding: 4px 8px; height: 100%; overflow: auto; }
.ks-toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.ks-match { width: 260px; }
.ks-limit { width: 130px; }
.ks-node { width: 180px; }
.ks-spacer { flex: 1; }
.ks-help { font-size: 12px; opacity: .75; }
.ks-alert { margin-bottom: 8px; }
.ks-empty { padding: 30px; text-align: center; opacity: .7; }
.ks-cards { display: flex; gap: 10px; margin-bottom: 6px; }
.ks-card { border: 1px solid rgba(128, 128, 128, .25); border-radius: 4px; padding: 10px 14px; min-width: 120px; }
.ks-card-v { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ks-card-k { font-size: 12px; opacity: .7; }
.ks-types { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 3px; }
.ks-type-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.ks-type-name { width: 50px; opacity: .8; }
.ks-type-n { width: 60px; text-align: right; font-variant-numeric: tabular-nums; }
.ks-bar { flex: 1; height: 8px; background: rgba(128, 128, 128, .15); border-radius: 4px; overflow: hidden; display: inline-block; }
.ks-bar-fill { display: block; height: 100%; background: #409eff; border-radius: 4px; min-width: 2px; }
.ks-count { display: flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums; }
.ks-count .ks-bar { flex: 0 0 60px; }
.ks-key { cursor: pointer; color: #409eff; font-family: monospace; }
.ks-key:hover { text-decoration: underline; }
.ks-pattern { font-size: 12px; }
.ks-desc { font-size: 12px; opacity: .85; }
.ks-filter { width: 300px; margin-bottom: 6px; }
</style>

<style>
/* dark theme: these tabs only inherit text colour, which would stay black */
.dark-mode .sample-queries, .dark-mode .key-stats { color: #f3f3f4; }
.dark-mode .sample-queries code, .dark-mode .key-stats code { color: #f3f3f4; background: rgba(255, 255, 255, .08); }
</style>
