// Browser replacement for the `electron` module (webpack alias). Covers exactly what
// ARDM's renderer used: ipcRenderer, remote.dialog/app, webFrame, shell, clipboard.
import { pickFiles, downloadFile } from './files';

const listeners = {};
const fire = (channel, ...args) => (listeners[channel] || []).forEach(fn => fn({}, ...args));
const prefersDark = () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    fire('os-theme-updated', { themeSource: localStorage.theme || 'system', shouldUseDarkColors: prefersDark() });
  });
}

window.addEventListener('beforeunload', () => fire('closingWindow'));

// Connection from the URL, ARDM CLI style: ?host=..&port=..&auth=..&name=..&cluster=1
function argvFromUrl() {
  const argv = [];
  new URL(window.location.href).searchParams.forEach((value, key) => {
    if (key === 'dark') return;
    argv.push(`--${key}`, value);
  });
  return argv;
}

const FONTS = ['Inter', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'Noto Sans', 'Ubuntu',
  'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Consolas', 'Menlo', 'Monaco', 'Courier New', 'monospace'];

export const ipcRenderer = {
  on(channel, fn) {
    (listeners[channel] = listeners[channel] || []).push(fn);
  },
  send(channel) {
    if (channel === 'get-all-fonts') setTimeout(() => fire('send-all-fonts', FONTS.slice()), 0);
    if (channel === 'update-check') setTimeout(() => fire('update-not-available', {}), 0);
    // minimizeWindow / toggleMaximize / hideWindow: no window chrome in a browser
  },
  invoke(channel, arg) {
    switch (channel) {
      case 'getMainArgs': return Promise.resolve({ argv: argvFromUrl() });
      case 'changeTheme': return Promise.resolve(arg === 'dark' || (arg !== 'light' && prefersDark()));
      case 'getTempPath': return Promise.reject(new Error('No temp directory in the web version'));
      default: return Promise.resolve(undefined);
    }
  },
};

export const remote = {
  getCurrentWindow: () => null,
  dialog: {
    // ARDM passes (window, options) or (options)
    showOpenDialog(win, opts) {
      const options = opts || win || {};
      const props = options.properties || [];
      const exts = (options.filters || []).flatMap(f => f.extensions || []);
      return pickFiles({ multiple: props.includes('multiSelections'), accept: exts.map(e => `.${e}`).join(',') })
        .then(paths => ({ canceled: !paths.length, filePaths: paths, bookmarks: undefined }));
    },
    showSaveDialog(win, opts) {
      const options = opts || win || {};
      const name = (options.defaultPath || 'download').split(/[\\/]/).pop();
      return Promise.resolve({ canceled: false, filePath: `download:${name}` });
    },
  },
  app: {
    startAccessingSecurityScopedResource: () => () => {},
    getPath: () => '',
  },
};

export const webFrame = {
  setZoomFactor(z) { document.body.style.zoom = z; },
  getZoomFactor() { return Number(document.body.style.zoom) || 1; },
};

export const shell = {
  openExternal(url) { window.open(url, '_blank', 'noopener'); },
};

export const clipboard = {
  writeText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return Promise.resolve();
  },
};

export { downloadFile };
export default { ipcRenderer, remote, webFrame, shell, clipboard };
