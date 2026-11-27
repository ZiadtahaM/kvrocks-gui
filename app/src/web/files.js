// Browser file handling. A picked file becomes a self-contained "path":
//   upload:<filename>:<base64 content>
// so it survives localStorage round trips (connection configs) and can be read by the
// fs shim in the browser or by server/redisFactory.mjs (TLS certs, SSH keys).

export function isUpload(p) {
  return typeof p === 'string' && p.startsWith('upload:');
}

export function uploadName(p) {
  if (!isUpload(p)) return p;
  return p.slice(7, p.indexOf(':', 7));
}

export function uploadContent(p) {
  return Buffer.from(p.slice(p.indexOf(':', 7) + 1), 'base64');
}

export function pickFiles({ multiple = false, accept = '' } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    accept && (input.accept = accept);
    input.style.display = 'none';
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(v);
    };
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      Promise.all(files.map(f => f.arrayBuffer().then((buf) => {
        const name = f.name.replace(/:/g, '_');
        return `upload:${name}:${Buffer.from(buf).toString('base64')}`;
      }))).then(done);
    });
    // a closed picker gives no event everywhere; treat focus return without change as cancel
    window.addEventListener('focus', () => setTimeout(() => done([]), 800), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

export function downloadFile(name, data) {
  const blob = new Blob([data], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}
