// Client for the CAD worker (cad.worker.js), which is started on first use and shared by everything on the page.
let worker = null, nextId = 0;
const waiting = new Map();
function start() {
  worker = new Worker(new URL('./cad.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    if (!w) return;
    if (data.progress) { w.onProgress?.(data.progress); return; }
    waiting.delete(data.id);
    data.error ? w.reject(new Error(data.error)) : w.resolve(data);
  };
  worker.onerror = (e) => {
    for (const w of waiting.values()) w.reject(new Error('CAD library did not load (run npm install in coil-designer) ' + (e.message || '')));
    waiting.clear(); worker = null;
  };
}
/** op 'mesh' -> {meshes}, op 'zip' -> {zip}. parts: from buildSequence (.parts or .coils). */
export const cadRun = (op, parts, onProgress) => new Promise((resolve, reject) => {
  if (!worker) start();
  waiting.set(++nextId, { resolve, reject, onProgress });
  worker.postMessage({ id: nextId, op, parts });
});

export function download(name, data) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
