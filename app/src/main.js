import Vue from 'vue';
import ElementUI from 'element-ui';
import 'font-awesome/css/font-awesome.css';
import App from './App';
import i18n from './i18n/i18n';
import bus from './bus';
import util from './util';
import storage from './storage';
import shortcut from './shortcut';

// vxe-table
// import VxeUITable from 'vxe-table';
import 'vxe-table/lib/style.css';
// Vue.use(VxeUITable);

Vue.prototype.$bus = bus;
Vue.prototype.$util = util;
Vue.prototype.$storage = storage;
Vue.prototype.$shortcut = shortcut;

Vue.use(ElementUI, { size: 'small' });
Vue.config.productionTip = false;

/* eslint-disable no-new */
const vue = new Vue({
  el: '#app',
  i18n,
  components: { App },
  template: '<App/>',
});

// handle uncaught exception (browser: no process.on('uncaughtException'))
window.addEventListener('unhandledrejection', (event) => {
  const err = event.reason;
  if (!err || !err.message) {
    return;
  }
  // command errors are already surfaced by the components that issued them
  console.warn('[kvrocks-gui] unhandled rejection:', err.message);
});

// first launch: add the connections the server suggests (KVGUI_DEFAULT_CONNECTIONS or KVROCKS_HOST/PORT)
if (!localStorage.kvguiDefaultsApplied) {
  fetch('api/defaults').then(r => r.json()).then(({ connections = [] }) => {
    if (Object.keys(storage.getConnections()).length === 0) {
      connections.forEach(c => storage.addConnection({
        host: c.host, port: c.port, auth: c.auth || '', username: c.username || '',
        name: c.name, separator: c.separator || ':', cluster: !!c.cluster, natMap: c.natMap,
        connectionReadOnly: !!c.readOnly,
      }));
      vue.$bus.$emit('refreshConnections');
    }
    localStorage.kvguiDefaultsApplied = '1';
  }).catch(() => {});
}

export default vue;
