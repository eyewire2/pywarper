// The walkthrough: each <section data-step> of the page shows one step of
// pywarper's pipeline in the view beside it, the step the reader has
// scrolled to.

import { loadScene } from "./data.js";
import { HEX, layerBuilders, places, TEAL_RAMP } from "./layers.js";
import { drawProfile } from "./profile.js";
import { exampleRows, facts, STEPS } from "./story.js";
import { drawTerms, termsColumns } from "./terms.js";
import { View } from "./view.js";

// ── the page ─────────────────────────────────────────────────────────

// The text's numbers, and what each call printed: the cell's own calls from
// the cell shown.
function fillText(meta, cellIndex) {
  const f = facts(meta, cellIndex);
  for (const el of document.querySelectorAll("[data-c]")) {
    const v = f[el.dataset.c];
    el.textContent = v ?? "?";
  }
  const logs = { ...meta.logs, ...(meta.cells[cellIndex]?.logs ?? {}) };
  for (const el of document.querySelectorAll("[data-log]")) {
    el.textContent = el.dataset.log
      .split(/\s+/)
      .map((k) => logs[k])
      .filter(Boolean)
      .join("\n");
    const box = el.closest("details");
    if (box) box.hidden = !el.textContent;
  }
}

// The terms' diagram: two real columns, to scale in z.
function terms(scene) {
  const meta = scene.meta;
  const somaDepth = meta.counts.soma_layer.depth;
  const title = document.getElementById("terms-title");
  title.textContent = "Depth at two places of the volume, to scale in z";
  const sub = document.createElement("span");
  sub.textContent =
    "Each column reads depth off its own ruler: from the ON band up a unit is a twelfth of the gap, " +
    `below it a unit puts the ON soma layer at ${somaDepth.toFixed(2).replace("-", "−")}. ` +
    "The ruler stops where the volume does.";
  title.append(sub);
  const [bottom, top] = meta.volume_z;
  drawTerms(document.getElementById("terms-chart"), termsColumns(scene), { bottom, top, somaDepth }, {
    grid: "#2a3346",
    bound: HEX.bound,
    text: "#8a93a5",
    column: "rgba(164, 170, 179, 0.06)",
    on: HEX.on,
    off: HEX.off,
    soma: HEX.teal,
  });
}

// A few colours for Python, by regular expression; enough for these lines.
function highlight() {
  const rules = [
    [/#.*$/gm, "c"],
    [/f?"[^"\n]*"/g, "s"],
    [/\b(import|as|from|if|for|in|None|True|False|print)\b/g, "k"],
    [/\b\d+(\.\d+)?\b/g, "n"],
  ];
  for (const el of document.querySelectorAll("pre code.py")) {
    const src = el.textContent;
    const marks = new Array(src.length).fill(null);
    for (const [re, cls] of rules) {
      for (const m of src.matchAll(re)) {
        if (marks.slice(m.index, m.index + m[0].length).some((x) => x)) continue;
        for (let i = m.index; i < m.index + m[0].length; i++) marks[i] = cls;
      }
    }
    let html = "";
    let open = null;
    for (let i = 0; i <= src.length; i++) {
      const cls = i < src.length ? marks[i] : null;
      if (cls !== open) {
        if (open) html += "</span>";
        if (cls) html += `<span class="${cls}">`;
        open = cls;
      }
      if (i < src.length) {
        html += src[i].replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]);
      }
    }
    el.innerHTML = html;
  }
}

function exampleTable(meta, onPick) {
  const body = document.getElementById("examples");
  body.replaceChildren();
  exampleRows(meta).forEach((r, k) => {
    const tr = document.createElement("tr");
    const cell = (text, sub) => {
      const td = document.createElement("td");
      td.append(text);
      if (sub) {
        const s = document.createElement("span");
        s.className = "state";
        s.textContent = sub;
        td.append(s);
      }
      return td;
    };
    tr.append(cell(r.label), cell(r.on[0], r.on[2]), cell(r.on[1]), cell(r.off[0], r.off[2]), cell(r.off[1]));
    tr.addEventListener("click", () => onPick(k));
    body.append(tr);
  });
}

async function main() {
  highlight();
  const scene = await loadScene("data");
  const meta = scene.meta;
  const params = new URLSearchParams(location.search);
  const cellIndex = Math.max(0, meta.cells.findIndex((c) => c.slug === params.get("cell")));
  fillText(meta, cellIndex);
  terms(scene);

  const [x0, x1, y0, y1] = meta.bounds;
  const [bottom, top] = meta.volume_z;
  const centre = [(x0 + x1) / 2, (y0 + y1) / 2, (bottom + top) / 2];
  const view = new View(document.getElementById("view"), centre);
  const hud = {
    title: document.getElementById("hud-title"),
    stage: document.getElementById("hud-stage"),
    legend: document.getElementById("hud-legend"),
    ramp: document.getElementById("hud-ramp"),
    rampLo: document.getElementById("ramp-lo"),
    rampHi: document.getElementById("ramp-hi"),
    rampBar: document.getElementById("ramp-bar"),
    flattenRow: document.getElementById("row-flatten"),
    flatten: document.getElementById("flatten"),
    stretch: document.getElementById("stretch"),
    stretchValue: document.getElementById("stretch-value"),
    sites: document.getElementById("hud-sites"),
    siteLabel: document.getElementById("site-label"),
  };
  view.setStretch(Number(hud.stretch.value));

  const builders = layerBuilders(scene, cellIndex);
  const built = new Map();
  let flatNow = 0;
  const layer = (key) => {
    if (!built.has(key)) {
      const l = builders[key]();
      l.morphs ??= l.morph ? [l.morph] : [];
      for (const m of l.morphs) m.set(flatNow);
      l.object.visible = false;
      view.add(l.object);
      built.set(key, l);
    }
    return built.get(key);
  };

  const spots = places(meta, scene, cellIndex);
  const radiusOf = (s) => Math.hypot(s.xy, s.z * view.stretch) * 1.1;
  const whole = () => Math.hypot((x1 - x0) / 2, (y1 - y0) / 2, ((top - bottom) / 2) * view.stretch) * 0.92;

  let current = null;
  let siteIndex = -1;
  let flatTarget = 0;
  let tween = null;
  const shown = {};

  function setFlatten(t) {
    flatNow = t;
    for (const l of built.values()) for (const m of l.morphs) m.set(t);
    hud.flatten.value = String(t);
    hud.stage.textContent = t <= 0
      ? "in the volume"
      : t >= 1
      ? "flattened"
      : `${Math.round(100 * t)}% flattened`;
  }

  function flattenTo(t, ms = 1100) {
    flatTarget = t;
    const from = flatNow;
    if (from === t) return setFlatten(t);
    const t0 = performance.now();
    const me = (tween = {});
    const step = (now) => {
      if (tween !== me) return;
      const u = Math.min(1, (now - t0) / ms);
      const e = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
      setFlatten(from + (t - from) * e);
      if (u < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function sitesNow() {
    const step = STEPS[current];
    if (step.sites === "examples") return spots.examples;
    if (step.sites === "rim") return spots.rim;
    if (step.sites === "cell" && spots.cell) {
      const b = flatTarget >= 0.5 ? spots.cell.flat : spots.cell.raw;
      return [{ ...b, label: spots.cell.label, look: step.look }];
    }
    return [];
  }

  function showSite() {
    const list = sitesNow();
    hud.sites.hidden = list.length === 0;
    if (!list.length) return;
    if (siteIndex >= list.length) siteIndex = list.length - 1;
    hud.siteLabel.textContent = siteIndex < 0
      ? `${list.length} to look at`
      : `${siteIndex + 1} / ${list.length} · ${list[siteIndex].label}`;
    for (const [k, tr] of [...document.querySelectorAll("#examples tr")].entries()) {
      tr.classList.toggle("here", STEPS[current].sites === "examples" && k === siteIndex);
    }
  }

  function flyTo(s, ms = 900) {
    view.frame(s.centre, radiusOf(s), ms, s.look);
  }

  function goSite(delta, exact = null) {
    const list = sitesNow();
    if (!list.length) return;
    if (exact !== null) siteIndex = exact;
    else {siteIndex = siteIndex < 0
        ? (delta > 0 ? 0 : list.length - 1)
        : (siteIndex + delta + list.length) % list.length;}
    flyTo(list[siteIndex]);
    showSite();
  }

  function frameWhole(look = null, ms = 900) {
    view.frame(centre, whole(), ms, look);
  }

  function legend(step) {
    hud.legend.replaceChildren();
    for (const key of step.layers) {
      const l = layer(key);
      const li = document.createElement("li");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = l.object.visible;
      box.addEventListener("change", () => {
        shown[`${current}:${key}`] = box.checked;
        l.object.visible = box.checked;
      });
      const sw = document.createElement("span");
      sw.className = "swatch";
      sw.style.background = l.hex;
      const label = document.createElement("label");
      label.append(box, sw, ` ${l.name} `);
      if (l.count) {
        const num = document.createElement("span");
        num.className = "num";
        num.textContent = l.count;
        label.append(num);
      }
      li.append(label);
      hud.legend.append(li);
    }
  }

  function showRamp(step) {
    hud.ramp.hidden = step.ramp !== "gap";
    if (step.ramp !== "gap") return;
    const g = meta.counts.gap;
    hud.rampLo.textContent = `${g.p5.toFixed(1)}`;
    hud.rampHi.textContent = `${g.p95.toFixed(1)} µm`;
    hud.rampBar.style.background = `linear-gradient(to right, ${TEAL_RAMP.join(", ")})`;
    hud.rampBar.title = "gap, µm; beyond the 5th and 95th percentile the colour stays";
  }

  // A stop is a step and where its view stands (in the volume or flat).
  function activate(key, at = 0) {
    const step = STEPS[key];
    if (!step) return;
    const t = step.flat[Math.min(at, step.flat.length - 1)];
    for (const el of document.querySelectorAll("[data-stop]")) {
      const here = el.closest("[data-step]").dataset.step === key;
      el.classList.toggle("active", here && Number(el.dataset.at ?? 0) === at);
    }
    if (key === current) {
      if (t !== flatTarget) {
        flattenTo(t);
        if (step.opens === "site" && siteIndex >= 0) goSite(0, siteIndex);
      }
      return;
    }
    current = key;
    siteIndex = -1;
    hud.title.textContent = step.title;
    for (const l of built.values()) l.object.visible = false;
    for (const k of step.layers) {
      const l = layer(k);
      l.object.visible = shown[`${key}:${k}`] ?? !(step.hidden ?? []).includes(k);
    }
    legend(step);
    showRamp(step);
    hud.flattenRow.hidden = !!step.rawOnly;
    flattenTo(t);
    if (step.opens === "site" && sitesNow().length) goSite(1);
    else {
      frameWhole(step.look);
      showSite();
    }
  }

  hud.flatten.addEventListener("input", () => {
    tween = null;
    flatTarget = Number(hud.flatten.value);
    setFlatten(flatTarget);
  });
  hud.stretch.addEventListener("input", () => {
    view.setStretch(Number(hud.stretch.value));
    hud.stretchValue.textContent = `${hud.stretch.value}×`;
  });
  document.getElementById("site-prev").addEventListener("click", () => goSite(-1));
  document.getElementById("site-next").addEventListener("click", () => goSite(1));
  document.getElementById("whole").addEventListener("click", () => {
    siteIndex = -1;
    frameWhole();
    showSite();
  });

  exampleTable(meta, (k) => {
    const section = document.getElementById("columns");
    if (current !== "columns") {
      section.scrollIntoView({ block: "start" });
      activate("columns", 0);
    }
    goSite(0, k);
  });

  // the menu of cells: another cell reloads the page at the step shown
  const select = document.getElementById("cell-select");
  if (meta.cells.length > 1) {
    meta.cells.forEach((c, k) => {
      const o = document.createElement("option");
      o.value = c.slug;
      o.textContent = c.label;
      o.selected = k === cellIndex;
      select.append(o);
    });
    select.hidden = false;
    select.addEventListener("change", () => {
      params.set("cell", select.value);
      location.href = `?${params}#${current ?? ""}`;
    });
  }

  const cell = meta.cells[cellIndex];
  if (cell) {
    const title = document.getElementById("profile-title");
    title.textContent = `Cable length by depth, ${cell.label}`;
    const sub = document.createElement("span");
    sub.textContent = `bins of ${cell.profile.bin_size} in depth; the ON band at 0, the OFF band at 12`;
    title.append(sub);
    drawProfile(
      document.getElementById("profile-chart"),
      document.querySelector("figure.chart"),
      cell.profile,
      [
        { name: "OFF band", depth: meta.depths.off, color: HEX.off },
        { name: "ON band", depth: meta.depths.on, color: HEX.on },
        { name: "ON soma layer", depth: meta.counts.soma_layer.depth, color: HEX.teal },
      ],
      {
        cable: HEX.cell,
        wash: "rgba(164, 170, 179, 0.28)",
        grid: "#1e2636",
        hdrWash: "rgba(157, 140, 240, 0.10)",
      },
    );
  }

  // The viewer's keys: X, Y, Z look along an axis (R from the other side),
  // [ and ] go through the step's places, F focuses on the one shown.
  let axisNow = { axis: "z", sign: 1 };
  document.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "x" || k === "y" || k === "z" || k === "r") {
      axisNow = k === "r" ? { axis: axisNow.axis, sign: -axisNow.sign } : { axis: k, sign: 1 };
      view.axisView(axisNow.axis, axisNow.sign, centre, whole());
    } else if (e.key === "]") goSite(1);
    else if (e.key === "[") goSite(-1);
    else if (k === "f") {
      const list = sitesNow();
      if (siteIndex >= 0 && list[siteIndex]) flyTo(list[siteIndex]);
      else frameWhole();
    } else return;
    e.preventDefault();
  });

  // a stop is shown once it crosses a band across the text: a third of the
  // way down, or below the view when the view sits on top (narrow screens)
  const narrow = globalThis.matchMedia("(max-width: 900px)").matches;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const key = e.target.closest("[data-step]").dataset.step;
        activate(key, Number(e.target.dataset.at ?? 0));
      }
    },
    { rootMargin: narrow ? "-68% 0px -27% 0px" : "-35% 0px -60% 0px" },
  );
  for (const el of document.querySelectorAll("[data-stop]")) observer.observe(el);
  frameWhole(STEPS.intro.look, 0);
  activate(document.querySelector("[data-step]").dataset.step, 0);
  document.getElementById("loading").hidden = true;
}

main().catch((err) => {
  const el = document.getElementById("loading");
  el.hidden = false;
  el.textContent = `Could not load the volume: ${err.message}`;
  console.error(err);
});
