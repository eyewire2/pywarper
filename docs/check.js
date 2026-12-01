// Checks the walkthrough against its data without a browser: reads
// data/scene.json and scene.bin as the page does, fills the text, builds every
// step's layers with three.js (no renderer), draws the depth profile, and
// lists what is missing, not finite or out of range, and every sentence that
// points at something a reader of the page cannot see.
//
//   deno run --allow-read --allow-env --config docs/deno.json docs/check.js
//
// It cannot show what the page looks like.

import { parseHTML } from "linkedom";

const here = new URL(".", import.meta.url);
const html = await Deno.readTextFile(new URL("index.html", here));
const { window, document } = parseHTML(html);
globalThis.window = window;
globalThis.document = document;

const { Scene } = await import("./js/data.js");
const { exampleRows, facts, STEPS } = await import("./js/story.js");
const { layerBuilders, places } = await import("./js/layers.js");
const { niceLength } = await import("./js/view.js");
const { drawProfile } = await import("./js/profile.js");
const { depthAt, drawTerms, heightAt, termsColumns } = await import("./js/terms.js");

const problems = [];
const note = (msg) => problems.push(msg);

// ── the data, as the page reads them ─────────────────────────────────
const meta = JSON.parse(await Deno.readTextFile(new URL("data/scene.json", here)));
const gz = await Deno.readFile(new URL("data/scene.bin", here));
const buffer = await new Response(
  new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip")),
).arrayBuffer();
const scene = new Scene(meta, buffer);
for (const [name, spec] of Object.entries(meta.arrays)) {
  const end = spec.offset +
    spec.length * { uint8: 1, uint16: 2, int16: 2, uint32: 4, float32: 4 }[spec.dtype];
  if (end > buffer.byteLength) note(`array ${name} runs past the bundle`);
}
const rowsOf = (name) => scene.xyz(name).length / 3;
for (
  const [a, b] of [
    ["nodes_raw", "nodes_flat"],
    ["soma_raw", "soma_flat"],
    ["pins_raw", "pins_flat"],
    ["cell0_raw", "cell0_flat"],
  ]
) {
  if (rowsOf(a) !== rowsOf(b)) note(`${a} and ${b} differ in length`);
}
if (rowsOf("nodes_raw") !== scene.get("nodes_kind").length) note("nodes_kind does not match nodes_raw");
const cells = meta.columns_grid.nx * meta.columns_grid.ny;
for (const n of ["col_on_median", "col_off_median", "col_on_state", "col_off_state", "col_gap"]) {
  if (scene.get(n).length !== cells) note(`${n}: ${scene.get(n).length} values for ${cells} columns`);
}
const gridN = meta.grid.nx * meta.grid.ny;
for (const n of ["grid_on", "grid_off", "grid_soma", "grid_flags"]) {
  if (scene.get(n).length !== gridN) note(`${n}: ${scene.get(n).length} values for ${gridN} vertices`);
}

// ── the scale bar: a round length, 56 to 140 pixels, at any zoom ──────
for (let e = -3; e <= 4; e += 0.01) {
  const pxPerUnit = 10 ** e;
  const { length, px } = niceLength(pxPerUnit);
  const mantissa = length / 10 ** Math.floor(Math.log10(length) + 1e-9);
  if (![1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-6)) {
    note(`scale bar: ${length} is not a round length`);
  }
  if (px < 56 - 1e-6 || px > 140 + 1e-6) note(`scale bar: ${px.toFixed(1)} px at ${pxPerUnit} px a µm`);
}

// ── the text ─────────────────────────────────────────────────────────
// every cell's facts; the text is filled with the first's
meta.cells.forEach((_, k) => {
  const fk = facts(meta, k);
  for (const [key, v] of Object.entries(fk)) {
    if (/NaN|undefined|null|Infinity/.test(String(v))) note(`cell ${k}: fact ${key} reads "${v}"`);
  }
  for (const key of ["warp_skeleton", "z_profile", "get_coverage"]) {
    if (!meta.cells[k].logs?.[key]) note(`cell ${k}: no log ${key}`);
  }
});
const f = facts(meta);
const logs = { ...meta.logs, ...meta.cells[0].logs };
for (const el of document.querySelectorAll("[data-c]")) {
  const v = f[el.dataset.c];
  if (v === undefined) note(`no fact for data-c="${el.dataset.c}"`);
  else if (/NaN|undefined|null|Infinity/.test(String(v))) note(`fact ${el.dataset.c} reads "${v}"`);
  else el.textContent = v;
}
for (const el of document.querySelectorAll("[data-log]")) {
  for (const k of el.dataset.log.split(/\s+/)) if (!logs[k]) note(`no log ${k}`);
}
// the middle column's nodes are the ones fit_bands counted there
meta.examples.forEach((e, k) => {
  const kind = scene.get(`example${k}_kind`);
  const middle = scene.get(`example${k}_middle`);
  for (const [band, b] of [["on", 0], ["off", 1]]) {
    let n = 0;
    for (let i = 0; i < kind.length; i++) if (middle[i] && kind[i] === b) n++;
    if (n !== e[band].count) {
      note(`example ${k}: ${n} ${band} nodes drawn, the column counted ${e[band].count}`);
    }
  }
});
const rows = exampleRows(meta);
if (rows.length !== 3) note(`${rows.length} example columns, expected 3`);

// ── the steps and their layers ───────────────────────────────────────
const sections = [...document.querySelectorAll("section[data-step]")];
for (const sec of sections) {
  const key = sec.dataset.step;
  const step = STEPS[key];
  if (!step) {
    note(`section ${key} has no step`);
    continue;
  }
  const stops = sec.matches("[data-stop]") ? 1 : sec.querySelectorAll("[data-stop]").length;
  if (stops !== step.flat.length) note(`step ${key}: ${stops} stops, ${step.flat.length} views`);
}
for (const key of Object.keys(STEPS)) {
  if (!sections.some((s) => s.dataset.step === key)) note(`step ${key} has no section`);
}

const builders = layerBuilders(scene);
const otherCells = meta.cells.slice(1).map((_, k) => layerBuilders(scene, k + 1));
const [x0, x1, y0, y1] = meta.bounds;
const [bottom, top] = meta.volume_z;
const ranges = [];
// The range of the positions of vertices `ids` (all when null).
const range = (a, ids = null) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let bad = 0;
  const n = ids ? ids.length : a.length / 3;
  for (let k = 0; k < n; k++) {
    const v = ids ? ids[k] : k;
    for (let ax = 0; ax < 3; ax++) {
      const x = a[3 * v + ax];
      if (!Number.isFinite(x)) {
        bad++;
        continue;
      }
      lo[ax] = Math.min(lo[ax], x);
      hi[ax] = Math.max(hi[ax], x);
    }
  }
  return { lo, hi, bad, n };
};

// The vertices of a morph that something in `object` draws: those its
// indexed geometries use, or all of them.
const drawnIds = (object, morph) => {
  const ids = new Set();
  let all = false;
  object.traverse((o) => {
    const g = o.geometry;
    if (!g || g.getAttribute("position") !== morph.attribute) return;
    if (!g.index) all = true;
    else for (const v of g.index.array) ids.add(v);
  });
  return all ? null : Uint32Array.from(ids);
};
const used = new Set(Object.values(STEPS).flatMap((s) => s.layers));
for (const key of used) {
  if (!builders[key]) {
    note(`no layer ${key}`);
    continue;
  }
  const l = builders[key]();
  if (!l.object) note(`layer ${key} draws nothing`);
  if (!l.name) note(`layer ${key} has no name`);
  const morphs = l.morphs ?? (l.morph ? [l.morph] : []);
  for (const [k, m] of morphs.entries()) {
    const ids = drawnIds(l.object, m);
    const raw = range(m.raw, ids);
    if (raw.bad) note(`layer ${key}: ${raw.bad} positions not finite in the volume`);
    if (raw.n === 0) note(`layer ${key}: nothing to draw`);
    // the bands and layers are filled in where no cell holds them, above the
    // top bound too, and the pins sit on them: they may leave the volume in z
    const free = ["onBand", "offBand", "somaLayer", "beyond", "pins"].includes(key);
    const inside = raw.lo[0] >= x0 - 1 && raw.hi[0] <= x1 + 1 && raw.lo[1] >= y0 - 1 && raw.hi[1] <= y1 + 1 &&
      (free || (raw.lo[2] >= bottom - 1 && raw.hi[2] <= top + 1));
    if (!inside) {
      note(`layer ${key}: drawn outside the volume (${raw.lo.map(Math.round)} to ${raw.hi.map(Math.round)})`);
    }
    const row = {
      layer: k ? `${key} ${k}` : key,
      points: raw.n,
      z_volume: `${raw.lo[2].toFixed(1)}–${raw.hi[2].toFixed(1)}`,
    };
    if (m.flat) {
      const flat = range(m.flat, ids);
      if (flat.bad) note(`layer ${key}: ${flat.bad} flat positions not finite`);
      if (m.flat.length !== m.raw.length) note(`layer ${key}: flat and raw differ in length`);
      row.z_flat = `${flat.lo[2].toFixed(1)}–${flat.hi[2].toFixed(1)}`;
      row.xy_flat = `${flat.lo[0].toFixed(0)}–${flat.hi[0].toFixed(0)}, ${flat.lo[1].toFixed(0)}–${
        flat.hi[1].toFixed(0)
      }`;
    }
    ranges.push(row);
  }
}
console.table(ranges);

// the other cells' layers, as the menu shows them
otherCells.forEach((b, k) => {
  for (const key of ["cell", "cellCover", "cellCut"]) {
    const l = b[key]();
    for (const m of l.morphs ?? [l.morph]) {
      const raw = range(m.raw);
      const flat = range(m.flat);
      if (raw.bad || flat.bad) note(`cell ${k + 1}, layer ${key}: positions not finite`);
      if (raw.lo[2] < bottom - 1 || raw.hi[2] > top + 1) {
        note(`cell ${k + 1}, layer ${key}: outside the volume`);
      }
    }
  }
});

const spots = places(meta, scene);
const cellSpots = meta.cells.flatMap((_, k) => {
  const c = places(meta, scene, k).cell;
  return [c.raw, c.flat];
});
for (const s of [...spots.examples, ...spots.rim, ...cellSpots]) {
  if (!s.centre.every(Number.isFinite) || !(s.xy > 0) || !(s.z >= 0)) {
    note(`a place is not finite: ${JSON.stringify(s)}`);
  }
}

// ── the depth profile ────────────────────────────────────────────────
const host = document.createElement("div");
const tipHost = document.createElement("div");
for (const [k, cell] of meta.cells.entries()) {
  const p = cell.profile;
  const svg = drawProfile(host, tipHost, p, [{ name: "ON band", depth: 0, color: "#3987e5" }], {
    cable: "#eee",
    wash: "#888",
    grid: "#333",
    hdrWash: "#222",
  });
  const line = svg.querySelector("polyline").getAttribute("points");
  if (/NaN|Infinity/.test(line)) note(`cell ${k}: the profile's line has points that are not finite`);
  if (p.x.length !== p.histogram.length || p.x.length !== p.length.length) {
    note(`cell ${k}: the profile's arrays differ in length`);
  }
  console.log(`${cell.slug}: profile of ${p.x.length} bins, depth ${p.extent.join(" to ")}`);
}

// ── the terms' diagram ───────────────────────────────────────────────
{
  const somaDepth = meta.counts.soma_layer.depth;
  const cols = termsColumns(scene);
  for (const col of cols) {
    for (const d of [-14, -3, 0, 5, 12, 20]) {
      const back = depthAt(col, heightAt(col, d, somaDepth), somaDepth);
      if (Math.abs(back - d) > 1e-9) note(`terms: depth ${d} comes back as ${back}`);
    }
    if (Math.abs(depthAt(col, col.soma, somaDepth) - somaDepth) > 1e-9) {
      note("terms: the soma layer is off its depth");
    }
    if (Math.abs(depthAt(col, col.off, somaDepth) - 12) > 1e-9) note("terms: the OFF band is off depth 12");
    console.log(
      `terms column ${col.where}: soma layer ${col.soma.toFixed(1)}, ON ${col.on.toFixed(1)}, ` +
        `OFF ${col.off.toFixed(1)} µm; the volume covers depth ` +
        `${depthAt(col, bottom, somaDepth).toFixed(1)} to ${depthAt(col, top, somaDepth).toFixed(1)}`,
    );
  }
  const svg = drawTerms(document.createElement("div"), cols, { bottom, top, somaDepth }, {
    grid: "#333",
    bound: "#999",
    text: "#888",
    column: "#111",
    on: "#00f",
    off: "#f80",
    soma: "#0a8",
  });
  const bad = [...svg.querySelectorAll("*")].filter((el) =>
    [...el.attributes].some((a) => /NaN|Infinity|undefined/.test(a.value))
  );
  if (bad.length) note(`terms: ${bad.length} elements with values that are not finite`);
}

// ── sentences a reader of the page cannot follow ─────────────────────
for (const s of document.querySelectorAll("script, style, pre")) s.remove();
const text = document.body.textContent.replace(/\s+/g, " ");
const pattern =
  /\b(earlier|previous(ly)?|this page called|first version|plan\b|plan's|items? \d|part \d|today's build|no longer|then\b|now\b|since\b)|dev\/|\.claude|\.html\b/gi;
for (const sentence of text.split(/(?<=[.!?])\s+/)) {
  if (pattern.test(sentence)) console.log(`flagged: ${sentence.trim()}`);
  pattern.lastIndex = 0;
}

if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const m of problems) console.log(`- ${m}`);
  Deno.exit(1);
}
console.log("\nno problems found");
