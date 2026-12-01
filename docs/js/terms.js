// The terms, drawn to scale in z: two real columns of the volume, each with
// the layers in it as the map has them, the gap between the bands, and the
// ruler the column reads depth from.

const SVG = "http://www.w3.org/2000/svg";

const fixed = (n, d = 1) =>
  Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n, d = 0) => (n < 0 ? `−${fixed(-n, d)}` : fixed(n, d));

// A column's height z at depth d: in steps of a twelfth of the gap from the ON
// band up, and in steps that put the soma layer at its depth below it.
export function heightAt(col, d, somaDepth, offDepth = 12) {
  if (d >= 0) return col.on + (d / offDepth) * (col.off - col.on);
  return col.on + (d / -somaDepth) * (col.on - col.soma);
}

// The depth at height z in a column (the inverse of heightAt).
export function depthAt(col, z, somaDepth, offDepth = 12) {
  if (z >= col.on) return ((z - col.on) / (col.off - col.on)) * offDepth;
  return ((z - col.on) / (col.on - col.soma)) * -somaDepth;
}

// columns: [{label, where, on, off, soma}], heights in µm; colors: CSS colours.
export function drawTerms(host, columns, { bottom, top, somaDepth }, colors) {
  const W = 560;
  const H = 440;
  const M = { left: 52, top: 26, bottom: 46 };
  const zMax = Math.ceil(top / 10) * 10;
  const Y = (z) => M.top + ((zMax - z) / zMax) * (H - M.top - M.bottom);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    "Two columns of the volume drawn to scale in z: the z bounds, the ON soma layer, the ON band, the " +
      "OFF band, the gap between the bands, and each column's depth ruler.",
  );
  const add = (tag, attrs, text) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    svg.append(el);
    return el;
  };

  // z, µm
  add("line", { x1: M.left, x2: M.left, y1: Y(0), y2: Y(zMax), stroke: colors.grid });
  for (let z = 0; z <= zMax; z += 10) {
    add("line", { x1: M.left - 5, x2: M.left, y1: Y(z), y2: Y(z), stroke: colors.grid });
    add("text", { x: M.left - 8, y: Y(z) + 4, "text-anchor": "end" }, String(z));
  }
  add(
    "text",
    { x: 14, y: Y(zMax / 2), "text-anchor": "middle", transform: `rotate(-90 14 ${Y(zMax / 2)})` },
    "z, µm",
  );

  // the z bounds, across both columns
  for (const [z, name, dy] of [[top, "top bound", -6], [bottom, "bottom bound", 14]]) {
    add("line", {
      x1: M.left,
      x2: W - 8,
      y1: Y(z),
      y2: Y(z),
      stroke: colors.bound,
      "stroke-dasharray": "5 4",
    });
    add(
      "text",
      { x: W - 8, y: Y(z) + dy, "text-anchor": "end", class: "key" },
      `${name}, z = ${fixed(z, 2)} µm`,
    );
  }

  columns.forEach((col, c) => {
    const left = 104 + c * 216;
    const width = 50;
    add("rect", {
      x: left,
      y: Y(top),
      width,
      height: Y(bottom) - Y(top),
      fill: colors.column,
      stroke: colors.grid,
    });

    // the ruler: a tick every 3 of depth, a number every 6, where the volume is
    const lo = Math.ceil(depthAt(col, bottom, somaDepth) / 3) * 3;
    const hi = Math.floor(depthAt(col, top, somaDepth) / 3) * 3;
    for (let d = lo; d <= hi; d += 3) {
      const y = Y(heightAt(col, d, somaDepth));
      const major = d % 6 === 0;
      add("line", { x1: left, x2: left + (major ? 10 : 6), y1: y, y2: y, stroke: colors.text });
      if (major) add("text", { x: left - 4, y: y + 4, "text-anchor": "end" }, signed(d));
    }

    // the layers, named beside the last column
    const layers = [
      ["OFF band", col.off, colors.off],
      ["ON band", col.on, colors.on],
      ["ON soma layer", col.soma, colors.soma],
    ];
    for (const [name, z, stroke] of layers) {
      add("line", { x1: left, x2: left + width, y1: Y(z), y2: Y(z), stroke, "stroke-width": 2.5 });
      if (c === columns.length - 1) {
        add("text", { x: left + width + 78, y: Y(z) + 4, class: "key" }, name);
      }
    }

    // the gap
    const bx = left + width + 6;
    add("path", { d: `M${bx} ${Y(col.off)} h5 V${Y(col.on)} h-5`, fill: "none", stroke: colors.text });
    add(
      "text",
      { x: bx + 9, y: (Y(col.off) + Y(col.on)) / 2 + 4, class: "key" },
      `${fixed(col.off - col.on)} µm`,
    );

    add("text", { x: left + width / 2, y: Y(bottom) + 24, "text-anchor": "middle", class: "key" }, col.label);
    add("text", { x: left + width / 2, y: Y(bottom) + 38, "text-anchor": "middle" }, col.where);
  });

  host.replaceChildren(svg);
  return svg;
}

// The two columns the diagram draws: the first two example columns, with the
// bands and the ON soma layer as the map has them there.
export function termsColumns(scene) {
  const { grid: g, examples } = scene.meta;
  const on = scene.get("grid_on");
  const off = scene.get("grid_off");
  const soma = scene.get("grid_soma");
  return examples.slice(0, 2).map((e) => {
    const k = Math.round((e.x - g.x0) / g.step) * g.ny + Math.round((e.y - g.x0) / g.step);
    return {
      label: `ON band at z = ${fixed(on[k], 0)} µm`,
      where: `x = ${fixed(e.x, 0)}, y = ${fixed(e.y, 0)} µm`,
      on: on[k],
      off: off[k],
      soma: soma[k],
    };
  });
}
