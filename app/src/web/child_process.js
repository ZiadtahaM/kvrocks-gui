// `child_process` alias. ARDM's custom formatters run a local shell command per value.
// In a shared web app that would mean running commands on the server for anyone who can
// reach it, so it is intentionally not supported.
const MESSAGE = 'Custom formatters run local shell commands and are disabled in the web version of Kvrocks GUI.';

export default {
  exec(cmd, opts, cb) {
    const callback = typeof opts === 'function' ? opts : cb;
    setTimeout(() => callback && callback(new Error(MESSAGE), '', MESSAGE), 0);
  },
};
