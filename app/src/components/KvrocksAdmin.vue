<template>
<div class="kvrocks-admin">
  <!-- node picker (cluster) + global actions -->
  <div class="kv-toolbar">
    <el-select v-if="nodes.length > 1" v-model="nodeIndex" size="mini" class="kv-node-select" @change="refreshAll">
      <el-option v-for="(n, i) in nodes" :key="i" :value="i" :label="nodeLabel(n)"></el-option>
    </el-select>
    <el-tag v-if="readOnly" type="warning" size="mini">read-only connection</el-tag>
    <el-tag v-if="info.server" size="mini" type="info">
      kvrocks {{ info.server.kvrocks_version || '?' }} · {{ info.server.kvrocks_mode || info.server.redis_mode }} · RocksDB {{ info.server.rocksdb_version }}
    </el-tag>
    <span class="kv-spacer"></span>
    <el-button size="mini" icon="el-icon-refresh" :loading="loading" @click="refreshAll">Refresh</el-button>
  </div>

  <el-tabs v-model="tab" class="kv-tabs" @tab-click="onTab">
    <!-- ======================== overview -->
    <el-tab-pane label="Overview" name="overview">
      <el-row :gutter="10">
        <el-col :span="8" v-for="card in overviewCards" :key="card.title">
          <el-card class="kv-card" shadow="never">
            <div slot="header"><i :class="card.icon"></i> {{ card.title }}</div>
            <div v-for="row in card.rows" :key="row[0]" class="kv-stat">
              <span class="kv-stat-k">{{ row[0] }}</span>
              <span class="kv-stat-v" :title="row[1]">{{ row[1] }}</span>
            </div>
          </el-card>
        </el-col>
      </el-row>

      <el-card class="kv-card" shadow="never">
        <div slot="header"><i class="fa fa-wrench"></i> Maintenance</div>
        <div class="kv-actions">
          <div class="kv-action">
            <el-button size="small" :loading="busy.dbsize" @click="recountKeys">Recount keys</el-button>
            <span class="kv-help">kvrocks keeps an estimated key count. <code>DBSIZE SCAN</code> recounts it in the background,
              then <code>DBSIZE</code> reads the new number. Last count: <b>{{ dbsize }}</b></span>
          </div>
          <div class="kv-action">
            <el-button size="small" type="warning" plain :disabled="readOnly" :loading="busy.compact" @click="compact">Compact</el-button>
            <span class="kv-help"><code>COMPACT</code> runs a full RocksDB compaction. Reclaims space after large deletes; heavy on I/O.</span>
          </div>
          <div class="kv-action">
            <el-button size="small" plain :disabled="readOnly" :loading="busy.bgsave" @click="simple('bgsave', 'BGSAVE')">Backup</el-button>
            <span class="kv-help"><code>BGSAVE</code> creates a RocksDB checkpoint in the backup dir.
              Last: {{ formatTime((info.persistence || {}).last_bgsave_time) }} ({{ (info.persistence || {}).last_bgsave_status || '-' }})</span>
          </div>
          <div class="kv-action">
            <el-button size="small" plain :disabled="readOnly" :loading="busy.flushbackup" @click="simple('flushbackup', 'FLUSHBACKUP', true)">Remove backups</el-button>
            <span class="kv-help"><code>FLUSHBACKUP</code> deletes the backups kept on the server.</span>
          </div>
        </div>
      </el-card>
    </el-tab-pane>

    <!-- ======================== rocksdb -->
    <el-tab-pane label="RocksDB" name="rocksdb">
      <el-input v-model="rocksFilter" size="mini" placeholder="Filter metrics" clearable class="kv-filter"></el-input>
      <el-table :data="rocksRowsShown" size="mini" border height="calc(100vh - 230px)">
        <el-table-column prop="metric" label="Metric" min-width="260" fixed></el-table-column>
        <el-table-column v-for="cf in rocksColumns" :key="cf" :prop="cf" :label="cf" min-width="110"></el-table-column>
      </el-table>
    </el-tab-pane>

    <!-- ======================== namespaces -->
    <el-tab-pane label="Namespaces" name="namespaces">
      <el-alert v-if="nsError" :title="nsError" type="info" :closable="false" show-icon class="kv-alert">
        <span slot="default">Namespaces isolate keys per token: a client that <code>AUTH</code>s with a namespace token only sees that
          namespace. kvrocks only allows them when <code>requirepass</code> is set; connect with the admin password to manage them.</span>
      </el-alert>
      <template v-else>
        <div class="kv-ns-add">
          <el-input v-model="nsForm.name" size="mini" placeholder="namespace" class="kv-ns-input"></el-input>
          <el-input v-model="nsForm.token" size="mini" placeholder="token" class="kv-ns-input" show-password></el-input>
          <el-button size="mini" type="primary" :disabled="readOnly || !nsForm.name || !nsForm.token" @click="nsAdd">Add</el-button>
          <span class="kv-help">To browse a namespace, create a connection that uses its token as the password.</span>
        </div>
        <el-table :data="namespaces" size="mini" border>
          <el-table-column prop="name" label="Namespace"></el-table-column>
          <el-table-column label="Token">
            <template slot-scope="{ row }">
              <code>{{ row.reveal ? row.token : '••••••••' }}</code>
              <el-button type="text" size="mini" @click="row.reveal = !row.reveal">{{ row.reveal ? 'hide' : 'show' }}</el-button>
            </template>
          </el-table-column>
          <el-table-column label="" width="200">
            <template slot-scope="{ row }">
              <el-button size="mini" :disabled="readOnly || row.name === '__namespace'" @click="nsSet(row)">Change token</el-button>
              <el-button size="mini" type="danger" plain :disabled="readOnly || row.name === '__namespace'" @click="nsDel(row)">Delete</el-button>
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-tab-pane>

    <!-- ======================== config -->
    <el-tab-pane label="Config" name="config">
      <div class="kv-config-bar">
        <el-input v-model="configFilter" size="mini" placeholder="Filter (e.g. rocksdb.block_cache)" clearable class="kv-filter"></el-input>
        <el-button size="mini" :disabled="readOnly" @click="configRewrite">Save to kvrocks.conf (CONFIG REWRITE)</el-button>
      </div>
      <el-table :data="configShown" size="mini" border height="calc(100vh - 230px)">
        <el-table-column prop="key" label="Parameter" min-width="280"></el-table-column>
        <el-table-column prop="value" label="Value" min-width="260">
          <template slot-scope="{ row }">
            <span class="kv-config-v" :class="{ 'kv-secret': isSecret(row.key) }">{{ isSecret(row.key) && row.value ? '••••••' : row.value }}</span>
          </template>
        </el-table-column>
        <el-table-column label="" width="80">
          <template slot-scope="{ row }">
            <el-button type="text" size="mini" :disabled="readOnly" @click="configEdit(row)">edit</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-tab-pane>

    <!-- ======================== cluster -->
    <el-tab-pane label="Cluster" name="cluster">
      <el-alert v-if="!clusterEnabled" type="info" :closable="false" show-icon class="kv-alert"
        title="This kvrocks runs standalone (cluster-enabled no)">
        <span slot="default">In cluster mode, kvrocks nodes receive their topology from a controller
          (e.g. kvrocks-controller) via <code>CLUSTERX SETNODES</code>. Add the connection with <b>Cluster</b> ticked to browse all shards.</span>
      </el-alert>
      <template v-else>
        <div class="kv-stat"><span class="kv-stat-k">Topology version (CLUSTERX VERSION)</span><span class="kv-stat-v">{{ cluster.version }}</span></div>
        <div class="kv-stat" v-for="(v, k) in cluster.info" :key="k"><span class="kv-stat-k">{{ k }}</span><span class="kv-stat-v">{{ v }}</span></div>
        <el-table :data="cluster.nodes" size="mini" border class="kv-cluster-table">
          <el-table-column prop="id" label="Node ID" min-width="200" show-overflow-tooltip></el-table-column>
          <el-table-column prop="addr" label="Address" min-width="150"></el-table-column>
          <el-table-column prop="flags" label="Role" min-width="110"></el-table-column>
          <el-table-column prop="master" label="Master" min-width="120" show-overflow-tooltip></el-table-column>
          <el-table-column prop="state" label="State" width="90"></el-table-column>
          <el-table-column prop="slots" label="Slots" min-width="160" show-overflow-tooltip></el-table-column>
        </el-table>
      </template>
    </el-tab-pane>
  </el-tabs>
</div>
</template>

<script type="text/javascript">
const SECRET_KEYS = ['requirepass', 'masterauth'];

export default {
  props: ['client', 'hotKeyScope'],
  data() {
    return {
      tab: 'overview',
      nodeIndex: 0,
      loading: false,
      info: {},
      dbsize: '-',
      busy: { dbsize: false, compact: false, bgsave: false, flushbackup: false },
      rocksFilter: '',
      namespaces: [],
      nsError: '',
      nsForm: { name: '', token: '' },
      config: [],
      configFilter: '',
      cluster: { version: '', info: {}, nodes: [] },
    };
  },
  computed: {
    nodes() {
      return this.client.nodes ? this.client.nodes('master') : [this.client];
    },
    node() {
      return this.nodes[this.nodeIndex] || this.client;
    },
    readOnly() {
      return !!(this.client.options && this.client.options.connectionReadOnly);
    },
    clusterEnabled() {
      return this.client.isCluster || (this.info.cluster && this.info.cluster.cluster_enabled === '1');
    },
    overviewCards() {
      const s = this.info.server || {};
      const st = this.info.stats || {};
      const cl = this.info.clients || {};
      const ks = this.info.keyspace || {};
      const rr = this.info.rocksdb || {};
      const hs = this.$util.humanFileSize;
      const hits = Number(st.keyspace_hits || 0);
      const misses = Number(st.keyspace_misses || 0);
      return [
        { title: 'Server', icon: 'fa fa-server', rows: [
          ['Version', s.kvrocks_version || s.version],
          ['Mode', s.kvrocks_mode || s.redis_mode],
          ['Uptime', `${s.uptime_in_days || 0} d (${s.uptime_in_seconds || 0} s)`],
          ['Port', s.tcp_port],
          ['Role', (this.info.replication || {}).role],
        ] },
        { title: 'Storage', icon: 'fa fa-hdd-o', rows: [
          ['DB size', hs(ks.used_db_size)],
          ['Keys (estimate)', this.parseDb(ks.db0).keys],
          ['Disk used', `${parseFloat(ks.used_disk_percent || 0).toFixed(1)}% of ${hs(ks.disk_capacity)}`],
          ['Max DB size', ks.max_db_size === '0' ? 'unlimited' : hs(ks.max_db_size)],
          ['Sequence', ks.sequence],
        ] },
        { title: 'Activity', icon: 'fa fa-tachometer', rows: [
          ['Clients', cl.connected_clients],
          ['Ops/sec', st.instantaneous_ops_per_sec],
          ['Hit rate', hits + misses ? `${((hits / (hits + misses)) * 100).toFixed(1)}%` : '-'],
          ['Block cache', hs(rr.block_cache_usage)],
          ['Compacting', rr.is_compacting === undefined ? (this.compactPending() ? 'pending bytes' : 'no') : rr.is_compacting],
        ] },
      ];
    },
    rocksTable() {
      const rocks = this.info.rocksdb || {};
      const rows = {};
      const cfs = new Set();
      Object.keys(rocks).forEach((k) => {
        const m = k.match(/^(.+)\[(.+)\]$/);
        const metric = m ? m[1] : k;
        const cf = m ? m[2] : 'all';
        cfs.add(cf);
        rows[metric] = rows[metric] || { metric };
        rows[metric][cf] = rocks[k];
      });
      const order = ['all', 'default', 'metadata', 'zset_score', 'pubsub', 'propagate', 'stream', 'search', 'index'];
      const columns = [...cfs].sort((a, b) => (order.indexOf(a) + 100 * (order.indexOf(a) < 0)) - (order.indexOf(b) + 100 * (order.indexOf(b) < 0)));
      return { rows: Object.values(rows), columns };
    },
    rocksColumns() {
      return this.rocksTable.columns;
    },
    rocksRowsShown() {
      const f = this.rocksFilter.toLowerCase();
      return this.rocksTable.rows.filter(r => !f || r.metric.toLowerCase().includes(f));
    },
    configShown() {
      const f = this.configFilter.toLowerCase();
      return this.config.filter(r => !f || r.key.toLowerCase().includes(f) || String(r.value).toLowerCase().includes(f));
    },
  },
  methods: {
    nodeLabel(n) {
      return n.nid || `${n.options.host}:${n.options.port}`;
    },
    call(...args) {
      return this.node.call(...args);
    },
    parseInfo(text) {
      const out = {};
      let section = 'misc';
      String(text).split(/\r?\n/).forEach((line) => {
        if (line.startsWith('#')) {
          section = line.slice(1).trim().toLowerCase();
          out[section] = out[section] || {};
          return;
        }
        const i = line.indexOf(':');
        if (i < 0) return;
        out[section] = out[section] || {};
        out[section][line.slice(0, i)] = line.slice(i + 1);
      });
      return out;
    },
    parseDb(v) {
      const out = {};
      String(v || '').split(',').forEach((kv) => {
        const [k, val] = kv.split('=');
        k && (out[k] = val);
      });
      return out;
    },
    compactPending() {
      const rocks = this.info.rocksdb || {};
      return Object.keys(rocks).some(k => k.startsWith('estimate_pending_compaction_bytes') && rocks[k] !== '0');
    },
    formatTime(ts) {
      if (!ts || ts === '0' || ts === '-1') return 'never';
      return new Date(Number(ts) * 1000).toLocaleString();
    },
    isSecret(key) {
      return SECRET_KEYS.includes(key);
    },
    errorMessage(e) {
      this.$message.error({ message: e.message, duration: 3000 });
    },

    refreshAll() {
      this.loading = true;
      const jobs = [this.loadInfo(), this.loadDbsize()];
      if (this.tab === 'namespaces') jobs.push(this.loadNamespaces());
      if (this.tab === 'config') jobs.push(this.loadConfig());
      if (this.tab === 'cluster') jobs.push(this.loadCluster());
      return Promise.all(jobs).finally(() => { this.loading = false; });
    },
    onTab() {
      if (this.tab === 'namespaces') this.loadNamespaces();
      if (this.tab === 'config' && !this.config.length) this.loadConfig();
      if (this.tab === 'cluster') this.loadCluster();
    },
    loadInfo() {
      return this.call('info')
        .then((text) => { this.info = this.parseInfo(text); })
        .catch(this.errorMessage);
    },
    loadDbsize() {
      return this.call('dbsize').then((n) => { this.dbsize = n; }).catch(() => {});
    },

    recountKeys() {
      this.busy.dbsize = true;
      this.call('dbsize', 'scan')
        .then(() => new Promise(r => setTimeout(r, 1500)))
        .then(() => this.loadDbsize())
        .then(() => this.$message.success(`Key count refreshed: ${this.dbsize}`))
        .catch(this.errorMessage)
        .finally(() => { this.busy.dbsize = false; });
    },
    compact() {
      this.$confirm('Run a full RocksDB compaction (COMPACT)? It can take a while and is I/O heavy.', 'Compact', { type: 'warning' })
        .then(() => {
          this.busy.compact = true;
          return this.call('compact').then(() => this.$message.success('Compaction started'));
        })
        .catch(e => e && e.message && this.errorMessage(e))
        .finally(() => { this.busy.compact = false; setTimeout(() => this.loadInfo(), 1000); });
    },
    simple(busyKey, command, confirm = false) {
      const run = () => {
        this.busy[busyKey] = true;
        return this.call(command.toLowerCase())
          .then(r => this.$message.success(`${command}: ${r}`))
          .finally(() => { this.busy[busyKey] = false; this.loadInfo(); });
      };
      (confirm ? this.$confirm(`Run ${command}?`, command, { type: 'warning' }).then(run) : run())
        .catch(e => e && e.message && this.errorMessage(e));
    },

    loadNamespaces() {
      this.nsError = '';
      return this.call('config', 'get', 'requirepass').then((r) => {
        if (Array.isArray(r) && r[1] === '') {
          throw new Error('requirepass is empty on this kvrocks, so it refuses to create namespaces');
        }
      }).then(() => this.call('namespace', 'get', '*')).then((flat) => {
        const list = [];
        for (let i = 0; i + 1 < flat.length; i += 2) list.push({ name: flat[i], token: flat[i + 1], reveal: false });
        this.namespaces = list;
      }).catch((e) => {
        this.namespaces = [];
        this.nsError = /requirepass|NOAUTH|admin/i.test(e.message)
          ? `Namespaces unavailable: ${e.message}` : e.message;
      });
    },
    nsAdd() {
      this.call('namespace', 'add', this.nsForm.name, this.nsForm.token).then(() => {
        this.$message.success(`Namespace ${this.nsForm.name} added`);
        this.nsForm = { name: '', token: '' };
        this.loadNamespaces();
      }).catch(this.errorMessage);
    },
    nsSet(row) {
      this.$prompt(`New token for namespace "${row.name}"`, 'Change token', { inputType: 'password' })
        .then(({ value }) => this.call('namespace', 'set', row.name, value))
        .then(() => { this.$message.success('Token changed'); this.loadNamespaces(); })
        .catch(e => e && e.message && this.errorMessage(e));
    },
    nsDel(row) {
      this.$confirm(`Delete namespace "${row.name}"? Its token stops working; the keys stay in storage.`, 'Delete namespace', { type: 'warning' })
        .then(() => this.call('namespace', 'del', row.name))
        .then(() => { this.$message.success('Namespace deleted'); this.loadNamespaces(); })
        .catch(e => e && e.message && this.errorMessage(e));
    },

    loadConfig() {
      return this.call('config', 'get', '*').then((flat) => {
        const rows = [];
        for (let i = 0; i + 1 < flat.length; i += 2) rows.push({ key: flat[i], value: flat[i + 1] });
        rows.sort((a, b) => a.key.localeCompare(b.key));
        this.config = rows;
      }).catch(this.errorMessage);
    },
    configEdit(row) {
      this.$prompt(`CONFIG SET ${row.key}`, 'Edit config', {
        inputValue: this.isSecret(row.key) ? '' : row.value,
        inputType: this.isSecret(row.key) ? 'password' : 'text',
      })
        .then(({ value }) => this.call('config', 'set', row.key, value === null ? '' : value))
        .then(() => { this.$message.success(`${row.key} updated (not yet persisted, use CONFIG REWRITE)`); this.loadConfig(); })
        .catch(e => e && e.message && this.errorMessage(e));
    },
    configRewrite() {
      this.$confirm('Write the running configuration to kvrocks.conf (CONFIG REWRITE)?', 'CONFIG REWRITE', { type: 'warning' })
        .then(() => this.call('config', 'rewrite'))
        .then(() => this.$message.success('kvrocks.conf rewritten'))
        .catch(e => e && e.message && this.errorMessage(e));
    },

    loadCluster() {
      if (!this.clusterEnabled) return Promise.resolve();
      return Promise.all([
        this.call('clusterx', 'version').catch(e => e.message),
        this.call('cluster', 'info').catch(e => e.message),
        this.call('cluster', 'nodes').catch(() => ''),
      ]).then(([version, info, nodes]) => {
        const infoObj = {};
        String(info).split(/\r?\n/).forEach((l) => {
          const i = l.indexOf(':');
          i > 0 && (infoObj[l.slice(0, i)] = l.slice(i + 1));
        });
        this.cluster = {
          version,
          info: infoObj,
          nodes: String(nodes).split('\n').filter(Boolean).map((line) => {
            const p = line.trim().split(' ');
            return { id: p[0], addr: p[1], flags: p[2], master: p[3], state: p[7], slots: p.slice(8).join(' ') };
          }),
        };
      });
    },
  },
  mounted() {
    this.refreshAll();
  },
};
</script>

<style scoped>
.kvrocks-admin { padding: 4px 8px; height: 100%; overflow: auto; }
.kv-toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.kv-spacer { flex: 1; }
.kv-node-select { width: 220px; }
.kv-card { margin-bottom: 10px; }
.kv-stat { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; border-bottom: 1px dashed rgba(128, 128, 128, .2); font-size: 13px; }
.kv-stat-k { opacity: .75; white-space: nowrap; }
.kv-stat-v { font-family: monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kv-actions { display: flex; flex-direction: column; gap: 10px; }
.kv-action { display: flex; align-items: center; gap: 12px; }
.kv-action .el-button { min-width: 130px; }
.kv-help { font-size: 12px; opacity: .8; }
.kv-filter { width: 320px; margin-bottom: 6px; }
.kv-config-bar { display: flex; gap: 8px; align-items: flex-start; }
.kv-ns-add { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
.kv-ns-input { width: 180px; }
.kv-alert { margin-bottom: 10px; }
.kv-cluster-table { margin-top: 10px; }
.kv-config-v { font-family: monospace; word-break: break-all; }
</style>
