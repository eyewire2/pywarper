// What the text says and what each step of it shows. No DOM and no three.js
// here, so it runs as it is in deno.

const int = (n) => Math.round(Number(n)).toLocaleString("en-US");
const fixed = (n, d = 1) =>
  Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (share, d = 1) => `${fixed(100 * share, d)}%`;
const signed = (n, d = 2) => (n < 0 ? `−${fixed(-n, d)}` : fixed(n, d));
const range = (a, b, d = 1) => `${signed(a, d)} to ${signed(b, d)}`;
const millions = (n) => `${fixed(n / 1e6, 1)} million`;

// The interval of a 95% region, or the depth of one bin.
const interval = ([a, b]) => (a === b ? signed(a, 1) : `${signed(a, 1)} to ${signed(b, 1)}`);
// "a", "a and b", "a, b and c"
const listed = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

// The number behind every data-c="…" of the page.
export function facts(meta, cellIndex = 0) {
  const c = meta.counts;
  const s = meta.settings;
  const st = c.states;
  const g = c.gap;
  const soma = c.soma_layer;
  const m = c.map;
  const cell = meta.cells[cellIndex];
  const [nx, ny] = c.lattice;
  const [x0, x1, y0, y1] = meta.bounds;
  const [bottom, top] = meta.volume_z;
  const needed = (n) => Math.ceil(s.min_fill * c.typical[n] - 1e-9);
  const out = {
    pywarper: meta.pywarper,
    skeliner: meta.skeliner,
    built: meta.built,
    on_cells: int(c.on_cells),
    off_cells: int(c.off_cells),
    volume: `${int(x1 - x0)} × ${int(y1 - y0)} × ${fixed(top - bottom, 1)}`,
    z_bounds: `${fixed(bottom, 2)} and ${fixed(top, 2)}`,
    aspect: int(Math.min(x1 - x0, y1 - y0) / (top - bottom)),
    depth_unit: fixed(g.median / (meta.depths.off - meta.depths.on), 1),
    gap_median: fixed(g.median, 1),
    on_nodes: millions(c.on_nodes),
    off_nodes: millions(c.off_nodes),
    drawn_on: int(c.drawn.on),
    drawn_off: int(c.drawn.off),
    off_somata: int(c.off_somata),
    off_somata_top: int(c.off_somata_top),
    spacing: fixed(s.spacing, 0),
    lattice: `${int(nx)} × ${int(ny)}`,
    clip_margin: fixed(s.clip_margin, 1),
    columns_all: int(nx * ny),
    on_held: int(st.on.held),
    on_cut: int(st.on.cut),
    on_thin: int(st.on.thin),
    off_held: int(st.off.held),
    off_cut: int(st.off.cut),
    off_thin: int(st.off.thin),
    typical_on: int(c.typical.on),
    typical_off: int(c.typical.off),
    needed_on: int(needed("on")),
    needed_off: int(needed("off")),
    neighbours: int(s.neighbours),
    smoothness: int(s.smoothness),
    gap_measured: int(g.measured),
    gap_carried: int(g.carried),
    gap_p5: fixed(g.p5, 1),
    gap_p95: fixed(g.p95, 1),
    gap_min: fixed(g.min_over_map, 1),
    gap_max: fixed(g.max_over_map, 1),
    both: int(c.columns.both),
    on_only: int(c.columns.on_only),
    off_only: int(c.columns.off_only),
    tissue_share: pct(c.tissue_share),
    on_observed: pct(c.observed.on),
    off_observed: pct(c.observed.off),
    on_z: `${fixed(c.on_z[0], 0)} to ${fixed(c.on_z[2], 0)}`,
    soma_smoothness: int(soma.settings.smoothness),
    soma_reach: int(soma.settings.reach),
    soma_neighbours: int(soma.settings.neighbours),
    soma_used: int(soma.used),
    soma_no_room: int(soma.no_room),
    soma_off_level: int(soma.off_level),
    soma_depth: signed(soma.depth, 2),
    soma_observed: pct(c.observed.soma),
    soma_field: range(soma.field[0], soma.field[1], 1),
    jump: int(m.jump),
    anchors: int(m.anchors),
    vertices: `${int(m.vertices[0])} × ${int(m.vertices[1])}`,
    length_on: `${fixed(m.length.on.length_scale_p1, 3)}–${fixed(m.length.on.length_scale_p99, 3)}`,
    length_off: `${fixed(m.length.off.length_scale_p1, 3)}–${fixed(m.length.off.length_scale_p99, 3)}`,
    anisotropy: fixed(Math.max(m.length.on.anisotropy_p99, m.length.off.anisotropy_p99), 4),
    top_depth: range(c.bounds_depth.top[0], c.bounds_depth.top[2], 1),
    bottom_depth: range(c.bounds_depth.bottom[0], c.bounds_depth.bottom[2], 1),
  };
  if (cell) {
    const p = cell.profile;
    // the region round the peak, and the rest of it
    const main = p.hdr.find(([a, b]) => a <= p.peak && p.peak <= b) ?? p.hdr[0];
    const rest = p.hdr.filter((h) => h !== main);
    const soma = cell.soma_depth === null ? null : signed(cell.soma_depth, 1);
    const own = {
      cell_label: cell.label,
      cell_id: cell.id,
      cell_nodes: int(cell.nodes),
      cell_extent: `${int(cell.extent_xy[0])} × ${int(cell.extent_xy[1])}`,
      cell_raw_z: `${fixed(cell.raw_z[0], 0)} to ${fixed(cell.raw_z[2], 0)}`,
      cell_depth: range(cell.depth[0], cell.depth[2], 1),
      cell_soma: soma === null ? "" : `, the soma at ${soma}`,
      bin_size: fixed(p.bin_size, 0),
      profile_peak: signed(p.peak, 1),
      profile_hdr: rest.length ? `${interval(main)}, with ${listed(rest.map(interval))}` : interval(main),
      profile_soma: soma === null ? "" : `; the soma sits at depth ${soma}`,
      extent_top: signed(p.extent[1], 0),
      cut_above: pct(cell.coverage.cut_above, 0),
      off_unsupported: pct(cell.coverage.off_unsupported, 0),
    };
    for (const k of Object.keys(own)) if (k in out) throw new Error(`fact ${k} is set twice`);
    Object.assign(out, own);
  }
  return out;
}

// How each example column is listed in the table.
export const STATE_NAMES = ["no node", "held", "cut off at a z bound", "too few nodes"];

export function exampleRows(meta) {
  return meta.examples.map((e) => ({
    label: e.label,
    on: [
      int(e.on.count),
      Number.isFinite(e.on.median) ? fixed(e.on.median, 1) : "—",
      STATE_NAMES[e.on.state],
    ],
    off: [
      int(e.off.count),
      Number.isFinite(e.off.median) ? fixed(e.off.median, 1) : "—",
      STATE_NAMES[e.off.state],
    ],
  }));
}

// Where the camera looks from: a direction from the target towards it.
export const LOOK = {
  oblique: [0.55, -1, 0.75],
  above: [0, -0.18, 1],
  side: [0, -1, 0.04],
  column: [0.35, -1, 0.3],
};

// Each step: the layers it draws (keys of main.js' layer builders), which of
// them start unticked, where the view stands at each of its stops (0 in the
// volume, 1 flat), what it opens on, and its places.
export const STEPS = {
  intro: {
    title: "The volume",
    layers: ["onNodes", "offNodes", "bounds"],
    flat: [0],
    look: LOOK.oblique,
  },
  cells: {
    title: "The starburst cells",
    layers: ["onNodes", "offNodes", "onSomata", "offSomata", "bounds"],
    flat: [0],
    look: LOOK.oblique,
  },
  columns: {
    title: "Columns",
    layers: ["examples", "neighbours", "examplesOn", "examplesOff", "neighbourNodes", "contextNodes"],
    hidden: ["contextNodes"],
    flat: [0],
    rawOnly: true,
    opens: "site",
    sites: "examples",
    look: LOOK.column,
  },
  held: {
    title: "Which columns hold a band",
    layers: ["colOnHeld", "colOnCut", "colOnThin", "colOffHeld", "colOffCut", "colOffThin", "bounds"],
    flat: [0],
    rawOnly: true,
    sites: "rim",
    look: LOOK.oblique,
  },
  gap: {
    title: "The gap between the bands",
    layers: ["gapMeasured", "gapCarried"],
    flat: [0],
    rawOnly: true,
    ramp: "gap",
    look: LOOK.above,
  },
  bands: {
    title: "The two bands",
    layers: ["onBand", "offBand", "onNodes", "offNodes", "bounds", "beyond"],
    hidden: ["onNodes", "offNodes", "beyond"],
    flat: [0],
    look: LOOK.oblique,
  },
  soma: {
    title: "A layer through the ON somata",
    layers: ["somaKept", "somaNoRoom", "somaOffLevel", "somaLayer", "onBand", "bounds", "beyond"],
    hidden: ["beyond"],
    flat: [0],
    look: LOOK.oblique,
  },
  map: {
    title: "The map",
    layers: ["onBand", "offBand", "somaLayer", "pins", "beyond", "bounds"],
    flat: [0, 1],
    look: LOOK.oblique,
  },
  warp: {
    title: "Flattening a cell",
    layers: ["cell", "onBand", "offBand", "somaLayer", "bounds", "beyond"],
    hidden: ["bounds", "beyond"],
    flat: [0, 1],
    opens: "site",
    sites: "cell",
    look: LOOK.oblique,
  },
  profile: {
    title: "Depth profiles",
    layers: ["cell", "onBand", "offBand", "somaLayer"],
    flat: [1],
    opens: "site",
    sites: "cell",
    look: LOOK.side,
  },
  coverage: {
    title: "Where the data end",
    layers: ["cellCover", "cellCut", "bounds", "onBand", "offBand", "beyond"],
    hidden: ["beyond"],
    flat: [1],
    look: LOOK.oblique,
  },
  reuse: {
    title: "Once a volume, then every cell",
    layers: ["onBand", "offBand", "somaLayer", "cell", "onNodes", "offNodes", "beyond"],
    hidden: ["onNodes", "offNodes", "beyond"],
    flat: [1],
    look: LOOK.oblique,
  },
};
