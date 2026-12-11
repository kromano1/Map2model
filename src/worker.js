// Builds the model off the main thread and sends back transferable arrays.
import { buildModel } from './mesh/build.js';

self.onmessage = (e) => {
  const { id, input } = e.data;
  try {
    const result = buildModel({
      ...input,
      onProgress: (step, fraction) => self.postMessage({ id, type: 'progress', step, fraction }),
    });
    const transfer = [];
    const parts = result.parts.map((p) => {
      const pos = Float32Array.from(p.mesh.pos);
      const idx = Uint32Array.from(p.mesh.idx);
      transfer.push(pos.buffer, idx.buffer);
      return { id: p.id, label: p.label, band: p.band, mesh: { pos, idx } };
    });
    self.postMessage({ id, type: 'done', parts, stats: result.stats }, transfer);
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err?.message ?? String(err) });
  }
};
