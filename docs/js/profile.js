// The depth profile of a flattened cell, as warp_skeleton records it: its
// cable length per depth bin (the histogram) and smoothed, with the layers'
// depths and the 95% region. Depth runs up, as z does in the view.

const SVG = "http://www.w3.org/2000/svg";

const el = (name, attrs = {}, parent = null) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (parent) parent.append(node);
  return node;
};

const int = (n) => Math.round(n).toLocaleString("en-US");
const signed = (n, d = 1) =>
  (n < 0 ? "−" : "") +
  Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

// Round tick steps (1, 2, 5 × 10^k) giving about `n` ticks over [lo, hi].
function ticks(lo, hi, n) {
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
  const out = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(Math.round(t / step) * step);
  return out;
}

// layers: [{name, depth, color}]; colours are CSS colours.
export function drawProfile(host, tipHost, profile, layers, { cable, wash, grid, hdrWash }) {
  const W = 560;
  const H = 320;
  const M = { left: 46, right: 120, top: 10, bottom: 40 };
  const [d0, d1] = profile.extent;
  const n = profile.x.length;
  const top = Math.max(...profile.histogram, ...profile.length);
  const xTicks = ticks(0, top, 4);
  const xMax = Math.max(top, xTicks[xTicks.length - 1]);
  const X = (v) => M.left + (v / xMax) * (W - M.left - M.right);
  const Y = (d) => M.top + ((d1 - d) / (d1 - d0)) * (H - M.top - M.bottom);
  const half = profile.bin_size / 2;

  const svg = el("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": "Depth profile of the flattened cell",
  });

  // the 95% region, under everything
  for (const [a, b] of profile.hdr) {
    el("rect", {
      x: M.left,
      width: W - M.left - M.right,
      y: Y(b + half),
      height: Y(a - half) - Y(b + half),
      fill: hdrWash,
    }, svg);
  }

  // recessive grid and axes
  for (const t of ticks(d0, d1, 8)) {
    el("line", { x1: M.left, x2: W - M.right, y1: Y(t), y2: Y(t), stroke: grid, "stroke-width": 1 }, svg);
    el("text", { x: M.left - 6, y: Y(t) + 4, "text-anchor": "end" }, svg).textContent = signed(t, 0);
  }
  for (const t of xTicks) {
    el("text", { x: X(t), y: H - M.bottom + 16, "text-anchor": "middle" }, svg).textContent = int(t);
  }
  el("line", { x1: M.left, x2: M.left, y1: M.top, y2: H - M.bottom, stroke: grid, "stroke-width": 1 }, svg);
  el("text", { x: M.left + (W - M.left - M.right) / 2, y: H - 6, "text-anchor": "middle" }, svg).textContent =
    "cable length per bin, µm";
  el("text", {
    x: 12,
    y: M.top + (H - M.top - M.bottom) / 2,
    "text-anchor": "middle",
    transform: `rotate(-90 12 ${M.top + (H - M.top - M.bottom) / 2})`,
  }, svg).textContent = "depth";

  // the histogram: a bar a bin, a 2px gap between bars
  const bars = el("g", {}, svg);
  for (let i = 0; i < n; i++) {
    const h = profile.histogram[i];
    if (!(h > 0)) continue;
    const y0 = Y(profile.x[i] + half) + 1;
    const y1 = Y(profile.x[i] - half) - 1;
    el("rect", {
      x: M.left,
      y: y0,
      width: Math.max(X(h) - M.left, 0),
      height: Math.max(y1 - y0, 0.5),
      fill: wash,
      rx: 2,
    }, bars);
  }

  // the layers' depths, labelled at the right end
  for (const l of layers) {
    if (l.depth < d0 || l.depth > d1) continue;
    el("line", {
      x1: M.left,
      x2: W - M.right + 6,
      y1: Y(l.depth),
      y2: Y(l.depth),
      stroke: l.color,
      "stroke-width": 1.5,
    }, svg);
    const t = el("text", { x: W - M.right + 10, y: Y(l.depth) + 4, class: "key" }, svg);
    t.textContent = `${l.name} ${signed(l.depth, l.depth % 1 ? 1 : 0)}`;
  }

  // the smoothed profile, 2px
  const pts = profile.x.map((d, i) => `${X(profile.length[i]).toFixed(1)},${Y(d).toFixed(1)}`);
  el("polyline", {
    points: pts.join(" "),
    fill: "none",
    stroke: cable,
    "stroke-width": 2,
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
  }, svg);

  // the legend: what the marks are
  const legend = el("g", { transform: `translate(${W - M.right + 10}, ${M.top + 4})` }, svg);
  const keys = [
    ["histogram", (g) => el("rect", { x: 0, y: -8, width: 14, height: 9, rx: 2, fill: wash }, g)],
    ["smoothed", (g) => el("line", { x1: 0, x2: 14, y1: -4, y2: -4, stroke: cable, "stroke-width": 2 }, g)],
    [
      "95% region",
      (g) => el("rect", { x: 0, y: -8, width: 14, height: 9, rx: 2, fill: hdrWash, stroke: grid }, g),
    ],
  ];
  keys.forEach(([name, mark], k) => {
    const g = el("g", { transform: `translate(0, ${k * 16})` }, legend);
    mark(g);
    el("text", { x: 20, y: 0, class: "key" }, g).textContent = name;
  });

  // hover: a crosshair on the bin under the pointer, and its values
  const cross = el("line", {
    x1: M.left,
    x2: W - M.right,
    stroke: cable,
    "stroke-width": 1,
    opacity: 0.6,
    visibility: "hidden",
  }, svg);
  const hit = el("rect", {
    x: M.left,
    y: M.top,
    width: W - M.left - M.right,
    height: H - M.top - M.bottom,
    fill: "transparent",
  }, svg);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  tipHost.append(tip);
  const binAt = (evt) => {
    const box = svg.getBoundingClientRect();
    const y = ((evt.clientY - box.top) / box.height) * H;
    const d = d1 - ((y - M.top) / (H - M.top - M.bottom)) * (d1 - d0);
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(profile.x[i] - d) < Math.abs(profile.x[best] - d)) best = i;
    return best;
  };
  hit.addEventListener("pointermove", (evt) => {
    const i = binAt(evt);
    cross.setAttribute("y1", Y(profile.x[i]));
    cross.setAttribute("y2", Y(profile.x[i]));
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.textContent = "";
    const lines = [
      `depth ${signed(profile.x[i] - half, 1)} to ${signed(profile.x[i] + half, 1)}`,
      `histogram ${int(profile.histogram[i])} µm`,
      `smoothed ${int(profile.length[i])} µm`,
    ];
    lines.forEach((t, k) => {
      if (k) tip.append(document.createElement("br"));
      tip.append(t);
    });
    const host = tipHost.getBoundingClientRect();
    const box = svg.getBoundingClientRect();
    tip.style.left = `${box.left - host.left + (X(xMax * 0.55) / W) * box.width}px`;
    tip.style.top = `${box.top - host.top + (Y(profile.x[i]) / H) * box.height - 52}px`;
  });
  hit.addEventListener("pointerleave", () => {
    cross.setAttribute("visibility", "hidden");
    tip.hidden = true;
  });

  host.replaceChildren(svg);
  return svg;
}
