// Runs the CAD kernel off the page thread. {id, op: 'mesh' | 'zip', parts} -> {id, meshes} or {id, zip}.
import * as r from '/vendor/replicad/replicad.js';
import opencascade from '/vendor/opencascade/replicad_single.js';
import { partSolid } from './bobbin.js';
import { zip } from './zip.js';

const ready = opencascade({ locateFile: (f) => '/vendor/opencascade/' + f }).then((oc) => r.setOC(oc));

self.onmessage = async ({ data: { id, op, parts } }) => {
  try {
    await ready;
    if (op === 'mesh') {
      const meshes = parts.map((p) => { const m = partSolid(r, p).mesh({ tolerance: 0.05, angularTolerance: 0.3 }); return { vertices: m.vertices, triangles: m.triangles }; });
      self.postMessage({ id, meshes });
    } else {
      const files = [];
      for (const [i, p] of parts.entries()) {
        files.push({ name: p.file, data: new Uint8Array(await partSolid(r, p).blobSTEP().arrayBuffer()) });
        self.postMessage({ id, progress: (i + 1) / parts.length });
      }
      const data = zip(files);
      self.postMessage({ id, zip: data }, [data.buffer]);
    }
  } catch (e) { self.postMessage({ id, error: String(e?.message || e) }); }
};
