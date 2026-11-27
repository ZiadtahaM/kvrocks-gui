// Browser side of server/codec.mjs: JSON with Buffers tagged as {$b: base64}.

export function encode(value) {
  if (Buffer.isBuffer(value)) return { $b: value.toString('base64') };
  if (value instanceof Uint8Array) return { $b: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((k) => { out[k] = encode(value[k]); });
    return out;
  }
  return value;
}

export function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    if (typeof value.$b === 'string' && Object.keys(value).length === 1) return Buffer.from(value.$b, 'base64');
    const out = {};
    Object.keys(value).forEach((k) => { out[k] = decode(value[k]); });
    return out;
  }
  return value;
}
