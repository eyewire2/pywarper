// What the view draws for each step: the layers, built from the scene, and
// the places a step flies to. Colour is data: ON blue, OFF orange, grey for
// what is not observed, light ink for the z bounds and what they cut off,
// teal for other quantities.

import * as THREE from "three";
import { LOOK } from "./story.js";
import { cylinder, disc, points, ring, segments, surface } from "./view.js";

export const HEX = {
  on: "#3987e5",
  off: "#d95926",
  onThin: "#9ec5f4",
  offThin: "#f4b393",
  unseen: "#5d626a",
  bound: "#a4aab3",
  teal: "#53bb8d",
  cell: "#eef0f3",
  pin: "#ffffff",
};
// The teal ramp for a magnitude, dark to light: on the dark ground, more is
// lighter.
export const TEAL_RAMP = ["#01432b", "#016040", "#037f56", "#059f6d", "#53bb8d", "#93d2b2", "#c9e9d7"];

const linear = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const COLOR = Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, linear(v)]));
const RAMP = TEAL_RAMP.map(linear);

const fmt = (n) => Math.round(n).toLocaleString("en-US");
const HELD = 1;
const CUT = 2;
const THIN = 3;

// A colour off the ramp for v in [lo, hi], clamped.
function ramp(v, lo, hi) {
  const u = Math.min(1, Math.max(0, (v - lo) / (hi - lo))) * (RAMP.length - 1);
  const k = Math.min(Math.floor(u), RAMP.length - 2);
  const f = u - k;
  return RAMP[k].map((c, a) => c + f * (RAMP[k + 1][a] - c));
}

// The rows of an (n, 3) array where keep(i) holds.
function rows(xyz, keep) {
  const idx = [];
  for (let i = 0; i < xyz.length / 3; i++) if (keep(i)) idx.push(i);
  const out = new Float32Array(3 * idx.length);
  idx.forEach((i, k) => out.set(xyz.subarray(3 * i, 3 * i + 3), 3 * k));
  return out;
}

// ── the layers ───────────────────────────────────────────────────────

// Each layer: the object the view draws, the positions it moves between the
// volume and the flat map (morphs), and how the panel lists it.
export function layerBuilders(scene, cellIndex = 0) {
  const meta = scene.meta;
  const [bottom, top] = meta.volume_z;
  const counts = meta.counts;

  const nodes = {
    raw: scene.xyz("nodes_raw"),
    flat: scene.xyz("nodes_flat"),
    kind: scene.get("nodes_kind"),
  };
  const soma = {
    raw: scene.xyz("soma_raw"),
    flat: scene.xyz("soma_flat"),
    kind: scene.get("soma_kind"),
    flag: scene.get("soma_flag"),
  };
  const sample = (kind, opts) => {
    const keep = (i) => nodes.kind[i] === kind;
    return points(rows(nodes.raw, keep), rows(nodes.flat, keep), opts);
  };
  const somata = (keep, opts) => points(rows(soma.raw, keep), rows(soma.flat, keep), opts);
  const countOf = (arr, keep) => {
    let n = 0;
    for (let i = 0; i < arr.length; i++) if (keep(i)) n++;
    return n;
  };

  // the columns of the lattice
  const cg = meta.columns_grid;
  const colXY = (k) => [cg.x0 + Math.floor(k / cg.ny) * cg.step, cg.x0 + (k % cg.ny) * cg.step];
  const columns = {
    on: { median: scene.um("col_on_median"), state: scene.get("col_on_state") },
    off: { median: scene.um("col_off_median"), state: scene.get("col_off_state") },
  };
  const medians = (band, state, color) => {
    const c = columns[band];
    const xyz = [];
    for (let k = 0; k < c.state.length; k++) {
      if (c.state[k] !== state || !Number.isFinite(c.median[k])) continue;
      xyz.push(...colXY(k), c.median[k]);
    }
    const p = points(Float32Array.from(xyz), null, { color, size: 2.5 });
    return { ...p, count: `${fmt(xyz.length / 3)} columns` };
  };
  const gap = scene.um("col_gap");
  const gapLayer = (measured) => {
    const xyz = [];
    const rgb = [];
    const [lo, hi] = [counts.gap.p5, counts.gap.p95];
    for (let k = 0; k < gap.length; k++) {
      const both = columns.on.state[k] === HELD && columns.off.state[k] === HELD;
      if (both !== measured) continue;
      xyz.push(...colXY(k), bottom);
      rgb.push(...ramp(gap[k], lo, hi));
    }
    const p = points(Float32Array.from(xyz), null, {
      colors: Float32Array.from(rgb),
      size: 3,
      opacity: measured ? 1 : 0.55,
    });
    return { ...p, count: `${fmt(xyz.length / 3)} columns` };
  };

  // the surfaces on the display grid
  const g = meta.grid;
  const flags = scene.get("grid_flags");
  const gridRaw = (z) => {
    const out = new Float32Array(3 * g.nx * g.ny);
    for (let i = 0; i < g.nx; i++) {
      for (let j = 0; j < g.ny; j++) {
        const k = i * g.ny + j;
        out[3 * k] = g.x0 + i * g.step;
        out[3 * k + 1] = g.x0 + j * g.step;
        out[3 * k + 2] = typeof z === "number" ? z : z[k];
      }
    }
    return out;
  };
  // a sheet over the tissue, or (beyond) over the rest of the map
  const inTissue = (k) => (flags[k] & 1) === 1;
  // `bit` is the layer's flag for "observed here": in its colour there, grey
  // elsewhere; 0 for a sheet in its colour everywhere
  const sheet = (name, bit, color, line, { beyond = false, every = 5, lineOpacity = 0.3 } = {}) => {
    const colors = new Float32Array(3 * flags.length);
    for (let k = 0; k < flags.length; k++) {
      colors.set(bit === 0 || flags[k] & bit ? color : COLOR.unseen, 3 * k);
    }
    const z = name === "top" ? top : name === "bottom" ? bottom : scene.get(`grid_${name}`);
    return surface(g.nx, g.ny, gridRaw(z), scene.xyz(`grid_${name}_flat`), colors, {
      every,
      line,
      lineOpacity,
      touches: inTissue,
      beyond,
    });
  };
  const bound = (name, beyond) => {
    const s = sheet(name, 0, COLOR.bound, COLOR.bound, { beyond, every: 10, lineOpacity: 0.2 });
    s.mesh.material.opacity = 0.05;
    return s;
  };
  const share = (layer) => `${(100 * counts.observed[layer]).toFixed(1)}% of the tissue observed`;

  // the nodes of the example columns and of the eight round each: of one
  // band in the middle column, or (kind null) of both in the eight round it
  const columnNodes = (kind) => {
    const parts = meta.examples.map((_, k) => {
      const of = scene.get(`example${k}_kind`);
      const middle = scene.get(`example${k}_middle`);
      const keep = kind === null ? (i) => !middle[i] : (i) => middle[i] && of[i] === kind;
      return rows(scene.xyz(`example${k}_nodes`), keep);
    });
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };

  // the cell shown
  const cell = meta.cells[cellIndex];
  const cellRaw = cell ? scene.xyz(`cell${cellIndex}_raw`) : null;
  const cellFlat = cell ? scene.xyz(`cell${cellIndex}_flat`) : null;
  const edges = cell ? scene.get(`cell${cellIndex}_edges`) : null;
  const cover = cell ? scene.get(`cell${cellIndex}_cover`) : null;
  const pairs = (xyz, keep) => {
    const out = [];
    for (let e = 0; e < edges.length / 2; e++) {
      if (!keep(e)) continue;
      const a = edges[2 * e];
      const b = edges[2 * e + 1];
      out.push(xyz[3 * a], xyz[3 * a + 1], xyz[3 * a + 2], xyz[3 * b], xyz[3 * b + 1], xyz[3 * b + 2]);
    }
    return Float32Array.from(out);
  };
  // an edge lies where the volume ends inside the profile's window when
  // either of its nodes does
  const cutAt = (v) => {
    const [lo, hi] = cell.profile.extent;
    return cover[2 * v] > lo || cover[2 * v + 1] < hi;
  };
  const cutEdge = (e) => cutAt(edges[2 * e]) || cutAt(edges[2 * e + 1]);

  return {
    onNodes: () => ({
      ...sample(0, { color: COLOR.on, size: 2, opacity: 0.8 }),
      name: "ON SAC nodes",
      hex: HEX.on,
      count: fmt(counts.drawn.on),
    }),
    offNodes: () => ({
      ...sample(1, { color: COLOR.off, size: 2, opacity: 0.8 }),
      name: "OFF SAC nodes",
      hex: HEX.off,
      count: fmt(counts.drawn.off),
    }),
    contextNodes: () => {
      const colors = new Float32Array(nodes.kind.length * 3);
      nodes.kind.forEach((k, i) => colors.set(k ? COLOR.off : COLOR.on, 3 * i));
      return {
        ...points(nodes.raw, null, { colors, size: 1.5, opacity: 0.18 }),
        name: "SAC nodes, a sample",
        hex: HEX.unseen,
        count: fmt(nodes.kind.length),
        rawOnly: true,
      };
    },
    onSomata: () => ({
      ...somata((i) => soma.kind[i] === 0, { color: COLOR.on, size: 6 }),
      name: "ON SAC somata",
      hex: HEX.on,
      count: fmt(counts.on_somata),
    }),
    offSomata: () => ({
      ...somata((i) => soma.kind[i] === 1, { color: COLOR.off, size: 6 }),
      name: "OFF SAC somata",
      hex: HEX.off,
      count: fmt(counts.off_somata),
    }),
    somaKept: () => ({
      ...somata((i) => soma.kind[i] === 0 && soma.flag[i] === 0, { color: COLOR.on, size: 6 }),
      name: "ON somata kept",
      hex: HEX.on,
      count: fmt(countOf(soma.kind, (i) => soma.kind[i] === 0 && soma.flag[i] === 0)),
    }),
    somaNoRoom: () => ({
      ...somata((i) => soma.kind[i] === 0 && soma.flag[i] === 1, { color: COLOR.bound, size: 7 }),
      name: "no room for the layer",
      hex: HEX.bound,
      count: fmt(countOf(soma.kind, (i) => soma.kind[i] === 0 && soma.flag[i] === 1)),
    }),
    somaOffLevel: () => ({
      ...somata((i) => soma.kind[i] === 0 && soma.flag[i] === 2, { color: COLOR.unseen, size: 7 }),
      name: "off the level",
      hex: HEX.unseen,
      count: fmt(countOf(soma.kind, (i) => soma.kind[i] === 0 && soma.flag[i] === 2)),
    }),

    examples: () => {
      const group = new THREE.Group();
      const s = meta.settings.spacing;
      for (const e of meta.examples) {
        group.add(cylinder(e.x, e.y, s, bottom, top, COLOR.bound, { opacity: 0.12, lineOpacity: 0.6 }));
        for (const band of ["on", "off"]) {
          const b = e[band];
          if (!Number.isFinite(b.median)) continue;
          const col = band === "on" ? COLOR.on : COLOR.off;
          group.add(disc(e.x, e.y, b.median, s, col, 0.75));
          const x = e.x + s + 2;
          const bar = segments(Float32Array.from([x, e.y, b.low, x, e.y, b.high]), null, { color: col });
          group.add(bar.object);
        }
      }
      return {
        object: group,
        morph: null,
        name: "the column, its medians and deciles",
        hex: HEX.bound,
        count: "",
        rawOnly: true,
      };
    },
    neighbours: () => {
      // the eight columns round each example, which overlap it, and their
      // medians
      const group = new THREE.Group();
      const s = meta.settings.spacing;
      for (const e of meta.examples) {
        for (const di of [-1, 0, 1]) {
          for (const dj of [-1, 0, 1]) {
            if (!di && !dj) continue;
            const [i, j] = [e.i + di, e.j + dj];
            if (i < 0 || j < 0 || i >= cg.nx || j >= cg.ny) continue;
            const [x, y] = [e.x + di * s, e.y + dj * s];
            group.add(
              cylinder(x, y, s, bottom, top, COLOR.unseen, { opacity: 0.03, lineOpacity: 0.35, lines: 6 }),
            );
            for (const band of ["on", "off"]) {
              const z = columns[band].median[i * cg.ny + j];
              if (Number.isFinite(z)) group.add(ring(x, y, z, s, COLOR.unseen, 0.8));
            }
          }
        }
      }
      return {
        object: group,
        morph: null,
        name: "the eight columns round it, their medians",
        hex: HEX.unseen,
        count: "",
        rawOnly: true,
      };
    },
    neighbourNodes: () => {
      const xyz = columnNodes(null);
      return {
        ...points(xyz, null, { color: COLOR.unseen, size: 2.5 }),
        name: "nodes in those eight",
        hex: HEX.unseen,
        count: "",
        rawOnly: true,
      };
    },
    examplesOn: () => {
      const xyz = columnNodes(0);
      return {
        ...points(xyz, null, { color: COLOR.on, size: 3 }),
        name: "ON nodes in the column",
        hex: HEX.on,
        count: "",
        rawOnly: true,
      };
    },
    examplesOff: () => {
      const xyz = columnNodes(1);
      return {
        ...points(xyz, null, { color: COLOR.off, size: 3 }),
        name: "OFF nodes in the column",
        hex: HEX.off,
        count: "",
        rawOnly: true,
      };
    },

    colOnHeld: () => ({ ...medians("on", HELD, COLOR.on), name: "ON band held", hex: HEX.on, rawOnly: true }),
    colOnCut: () => ({
      ...medians("on", CUT, COLOR.bound),
      name: "ON band cut off at a z bound",
      hex: HEX.bound,
      rawOnly: true,
    }),
    colOnThin: () => ({
      ...medians("on", THIN, COLOR.onThin),
      name: "too few ON nodes",
      hex: HEX.onThin,
      rawOnly: true,
    }),
    colOffHeld: () => ({
      ...medians("off", HELD, COLOR.off),
      name: "OFF band held",
      hex: HEX.off,
      rawOnly: true,
    }),
    colOffCut: () => ({
      ...medians("off", CUT, COLOR.bound),
      name: "OFF band cut off at a z bound",
      hex: HEX.bound,
      rawOnly: true,
    }),
    colOffThin: () => ({
      ...medians("off", THIN, COLOR.offThin),
      name: "too few OFF nodes",
      hex: HEX.offThin,
      rawOnly: true,
    }),
    gapMeasured: () => ({ ...gapLayer(true), name: "gap measured", hex: TEAL_RAMP[4], rawOnly: true }),
    gapCarried: () => ({
      ...gapLayer(false),
      name: "gap carried from the nearest",
      hex: TEAL_RAMP[2],
      rawOnly: true,
    }),

    onBand: () => ({
      ...sheet("on", 2, COLOR.on, [0.75, 0.85, 1]),
      name: "ON band",
      hex: HEX.on,
      count: share("on"),
    }),
    offBand: () => ({
      ...sheet("off", 4, COLOR.off, [1, 0.85, 0.75]),
      name: "OFF band",
      hex: HEX.off,
      count: share("off"),
    }),
    somaLayer: () => ({
      ...sheet("soma", 8, COLOR.teal, [0.8, 1, 0.9]),
      name: "ON soma layer",
      hex: HEX.teal,
      count: share("soma"),
    }),
    bounds: () => {
      const parts = ["top", "bottom"].map((name) => bound(name, false));
      const group = new THREE.Group();
      group.add(...parts.map((p) => p.object));
      return {
        object: group,
        morphs: parts.map((p) => p.morph),
        name: "z bounds of the volume",
        hex: HEX.bound,
        count: "",
      };
    },
    beyond: () => {
      const parts = [
        sheet("on", 2, COLOR.on, [0.75, 0.85, 1], { beyond: true }),
        sheet("off", 4, COLOR.off, [1, 0.85, 0.75], { beyond: true }),
        sheet("soma", 8, COLOR.teal, [0.8, 1, 0.9], { beyond: true }),
        bound("top", true),
        bound("bottom", true),
      ];
      const group = new THREE.Group();
      group.add(...parts.map((p) => p.object));
      return {
        object: group,
        morphs: parts.map((p) => p.morph),
        name: "the layers and bounds beyond the tissue",
        hex: HEX.unseen,
        count: "",
      };
    },
    pins: () => ({
      ...points(scene.xyz("pins_raw"), scene.xyz("pins_flat"), { color: COLOR.pin, size: 13, ring: true }),
      name: "pinned vertices",
      hex: HEX.pin,
      count: fmt(scene.xyz("pins_raw").length / 3),
    }),

    cell: () => ({
      ...segments(pairs(cellRaw, () => true), pairs(cellFlat, () => true), { color: COLOR.cell }),
      name: cell.label,
      hex: HEX.cell,
      count: `${fmt(cell.nodes)} nodes`,
    }),
    cellCover: () => ({
      ...segments(pairs(cellRaw, (e) => !cutEdge(e)), pairs(cellFlat, (e) => !cutEdge(e)), {
        color: COLOR.cell,
      }),
      name: "cable the volume covers",
      hex: HEX.cell,
      count: "",
    }),
    cellCut: () => ({
      ...segments(pairs(cellRaw, cutEdge), pairs(cellFlat, cutEdge), { color: COLOR.unseen }),
      name: "the volume ends inside the window",
      hex: HEX.unseen,
      count: "",
    }),
  };
}

// ── places ───────────────────────────────────────────────────────────

// A place: its centre (µm), how far it reaches sideways and in z (µm), and
// where to look from.
export function places(meta, scene, cellIndex = 0) {
  const half = (lo, hi) => (hi - lo) / 2;
  const examples = meta.examples.map((e) => {
    const zs = [e.on.low, e.on.high, e.off.low, e.off.high].filter(Number.isFinite);
    const lo = Math.min(...zs);
    const hi = Math.max(...zs);
    return {
      centre: [e.x, e.y, (lo + hi) / 2],
      xy: 12,
      z: half(lo, hi) + 4,
      label: e.label,
      look: LOOK.column,
    };
  });
  const rim = examples.slice(1).map((s) => ({ ...s, xy: 120, z: s.z + 10, look: LOOK.oblique }));
  const box = (xyz) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < xyz.length; i++) {
      const a = i % 3;
      lo[a] = Math.min(lo[a], xyz[i]);
      hi[a] = Math.max(hi[a], xyz[i]);
    }
    return {
      centre: lo.map((l, a) => (l + hi[a]) / 2),
      xy: Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 2,
      z: (hi[2] - lo[2]) / 2,
    };
  };
  const shown = meta.cells[cellIndex];
  const cell = shown
    ? {
      raw: box(scene.xyz(`cell${cellIndex}_raw`)),
      flat: box(scene.xyz(`cell${cellIndex}_flat`)),
      label: shown.label,
    }
    : null;
  return { examples, rim, cell };
}
