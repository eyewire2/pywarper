// Reads what docs/build.py wrote: scene.json (the numbers, the logs, the
// example columns and cells, and where each array lies in the bundle) and
// scene.bin (the arrays, gzipped). No DOM and no three.js here, so it runs as
// it is in deno.

const TYPES = {
  uint8: Uint8Array,
  uint16: Uint16Array,
  int16: Int16Array,
  uint32: Uint32Array,
  float32: Float32Array,
};

//: int16 code for "no value" in arrays of hundredths of a µm.
export const NAN16 = -32768;

export async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

// The bundle's bytes; a server may already have unzipped them.
async function fetchBundle(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.buffer;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export async function loadScene(base) {
  const [meta, buffer] = await Promise.all([
    fetchJSON(`${base}/scene.json`),
    fetchBundle(`${base}/scene.bin`),
  ]);
  return new Scene(meta, buffer);
}

export class Scene {
  constructor(meta, buffer) {
    this.meta = meta;
    this.buffer = buffer;
  }

  has(name) {
    return name in this.meta.arrays;
  }

  // The array as it is stored.
  get(name) {
    const spec = this.meta.arrays[name];
    if (!spec) throw new Error(`no array ${name} in the scene`);
    return new TYPES[spec.dtype](this.buffer, spec.offset, spec.length);
  }

  // (n, 3) positions, µm, interleaved: stored as float32 or as uint16 per
  // axis with an offset and a step.
  xyz(name) {
    const spec = this.meta.arrays[name];
    const raw = this.get(name);
    if (spec.dtype === "float32") return raw;
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const a = i % 3;
      out[i] = spec.lo[a] + raw[i] * spec.step[a];
    }
    return out;
  }

  // Values in µm stored as int16 hundredths; NaN where there is none.
  um(name) {
    const raw = this.get(name);
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw[i] === NAN16 ? NaN : raw[i] / 100;
    return out;
  }
}

// Depth (ON band 0, OFF band 12) of a height in the flat map.
export function depthOf(meta, w) {
  const { med_on: on, med_off: off } = meta.counts.map;
  return (meta.depths.off - meta.depths.on) * ((w - on) / (off - on)) + meta.depths.on;
}
