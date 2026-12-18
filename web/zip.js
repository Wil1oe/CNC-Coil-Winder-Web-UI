// A minimal ZIP writer (stored, no compression): enough to hand over a set of STEP files.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = (data) => { let c = 0xffffffff; for (const b of data) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** files: [{name (ASCII), data: Uint8Array}] -> Uint8Array of the archive. */
export function zip(files) {
  const out = [], dir = [];
  let offset = 0;
  const record = (fields, ...tail) => {
    const size = fields.reduce((n, [bytes]) => n + bytes, 0), b = new Uint8Array(size), v = new DataView(b.buffer);
    let at = 0;
    for (const [bytes, value] of fields) { bytes === 4 ? v.setUint32(at, value, true) : v.setUint16(at, value, true); at += bytes; }
    return [b, ...tail];
  };
  const DATE = [2, 0x21];                                            // 1980-01-01: the archive is reproducible
  for (const f of files) {
    const name = new TextEncoder().encode(f.name), crc = crc32(f.data), n = f.data.length;
    const common = [[2, 20], [2, 0], [2, 0], [2, 0], DATE, [4, crc], [4, n], [4, n], [2, name.length], [2, 0]];
    out.push(...record([[4, 0x04034b50], ...common], name, f.data));
    dir.push(...record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]], name));
    offset += 30 + name.length + n;
  }
  const dirSize = dir.reduce((n, b) => n + b.length, 0);
  const all = [...out, ...dir, ...record([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, dirSize], [4, offset], [2, 0]])];
  const result = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) { result.set(b, at); at += b.length; }
  return result;
}
