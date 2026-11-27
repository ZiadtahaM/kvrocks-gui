// Minimal `fs` for the browser (webpack alias). Reads "upload:" paths produced by
// files.js; writes to "download:<name>" paths trigger a browser download.
import { isUpload, uploadContent, downloadFile } from './files';

function read(p) {
  if (!isUpload(p)) throw new Error(`Cannot read "${p}" in the browser, select the file again`);
  return uploadContent(p);
}

function write(p, data) {
  const name = String(p).startsWith('download:') ? String(p).slice(9) : String(p).split(/[\\/]/).pop();
  downloadFile(name, data);
}

export default {
  existsSync: p => isUpload(p),
  readFileSync(p, enc) {
    const buf = read(p);
    return (typeof enc === 'string' || (enc && enc.encoding)) ? buf.toString(enc.encoding || enc) : buf;
  },
  readFile(p, enc, cb) {
    const callback = typeof enc === 'function' ? enc : cb;
    try {
      callback(null, this.readFileSync(p, typeof enc === 'function' ? undefined : enc));
    } catch (e) {
      callback(e);
    }
  },
  createReadStream(p) {
    return { kvguiBuffer: read(p) };
  },
  writeFile(p, data, opt, cb) {
    const callback = typeof opt === 'function' ? opt : cb;
    write(p, data);
    callback && setTimeout(() => callback(null), 0);
  },
  writeFileSync(p, data) {
    write(p, data);
  },
};
