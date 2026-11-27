// Minimal `readline` for the browser (webpack alias): line events over a buffer from fs.js.
import { EventEmitter } from 'events';

export default {
  createInterface({ input }) {
    const rl = new EventEmitter();
    setTimeout(() => {
      const text = input && input.kvguiBuffer ? input.kvguiBuffer.toString('utf8') : '';
      text.split(/\r?\n/).forEach(line => rl.emit('line', line));
      rl.emit('close');
    }, 0);
    rl.close = () => {};
    return rl;
  },
};
