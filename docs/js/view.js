// The 3D view: one world in µm, its z stretched, holding what a step draws
// (points, surfaces with their grid lines, line segments, columns). Each
// object drawn both in the volume and in the flat map keeps both positions
// and is moved between them by one number, 0 in the volume, 1 flat. The
// camera works as skeliner's viewer does: it turns freely about its target,
// right-click (or Ctrl/Cmd-click) centres on the point under the pointer, and
// an axis gizmo shows which way it faces.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const BACKGROUND = 0x0a0f1a;
const GIZMO_SIZE = 96;

export class View {
  constructor(host, centre) {
    this.host = host;
    this.centre = centre;
    this.stretch = 1;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    host.appendChild(this.renderer.domElement);
    const dom = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BACKGROUND);
    this.camera = new THREE.PerspectiveCamera(50, 1, 1, 100000);
    this.camera.up.set(0, 0, 1);
    this.scene.add(this.camera);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 0.9);
    key.position.set(1, 1, 1);
    this.camera.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(-1, -0.5, -1);
    this.scene.add(fill);

    // the world in µm: centred on `centre`, z stretched
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.setStretch(1);

    this.controls = new OrbitControls(this.camera, dom);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.enableRotate = false;
    this.turning(dom);
    this.recentring(dom);
    dom.addEventListener("contextmenu", (e) => e.preventDefault());

    this.raycaster = new THREE.Raycaster();
    this.flight = null;
    this.gizmo = makeGizmo(host);
    this.scaleBar = makeScaleBar(host);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const tick = (t) => {
      this.fly(t);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.gizmo.render(this.camera);
      this.scaleBar.update(this.pxPerUnit(), this.stretch);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // How many pixels a µm spans across the view at the point it turns round
  // (the orbit's target), where the scale bar holds.
  pxPerUnit() {
    const d = this.camera.position.distanceTo(this.controls.target) || 1;
    const h = this.host.clientHeight || 1;
    return h / (2 * d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
  }

  resize() {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // z drawn `s` times as long as x and y, about the volume's centre.
  setStretch(s) {
    this.stretch = s;
    const [cx, cy, cz] = this.centre;
    this.world.scale.set(1, 1, s);
    this.world.position.set(-cx, -cy, -cz * s);
    this.world.updateMatrixWorld(true);
  }

  // A point in µm where the view draws it.
  toScene(p) {
    const [cx, cy, cz] = this.centre;
    return [p[0] - cx, p[1] - cy, (p[2] - cz) * this.stretch];
  }

  add(object) {
    this.world.add(object);
  }

  // The viewer's turn: a drag turns the camera about its own up and right
  // axes round the target, the up axis turning with it.
  turning(dom) {
    const down = new Set();
    let last = null;
    dom.addEventListener("pointerdown", (e) => {
      down.add(e.pointerId);
      const plain = e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey;
      last = plain && down.size === 1 ? { x: e.clientX, y: e.clientY } : null;
    });
    globalThis.addEventListener("pointermove", (e) => {
      if (!last || down.size !== 1) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      if (dx || dy) {
        this.flight = null;
        this.turn(dx, dy);
      }
    });
    const up = (e) => {
      down.delete(e.pointerId);
      last = null;
    };
    globalThis.addEventListener("pointerup", up);
    globalThis.addEventListener("pointercancel", up);
  }

  turn(dx, dy) {
    const speed = 0.005;
    const cam = this.camera;
    const target = this.controls.target;
    const offset = cam.position.clone().sub(target);
    const qx = new THREE.Quaternion().setFromAxisAngle(cam.up, -dx * speed);
    const right = new THREE.Vector3().crossVectors(cam.up, offset).normalize();
    const qy = new THREE.Quaternion().setFromAxisAngle(right, -dy * speed);
    offset.applyQuaternion(qx).applyQuaternion(qy);
    cam.up.applyQuaternion(qx).applyQuaternion(qy);
    cam.position.copy(target).add(offset);
    cam.lookAt(target);
  }

  // The viewer's recentre: a right-click (or Ctrl/Cmd-click) that does not
  // drag puts the target on what is drawn under the pointer, the camera
  // keeping its distance and direction.
  recentring(dom) {
    dom.addEventListener("pointerdown", (e) => {
      if (e.shiftKey) return;
      const right = e.button === 2;
      const ctrl = e.button === 0 && (e.ctrlKey || e.metaKey);
      if (!right && !ctrl) return;
      const at = { x: e.clientX, y: e.clientY };
      const target = this.controls.target.clone();
      const position = this.camera.position.clone();
      const onUp = (u) => {
        dom.removeEventListener("pointerup", onUp);
        if (Math.hypot(u.clientX - at.x, u.clientY - at.y) > 5) return;
        this.controls.target.copy(target);
        this.camera.position.copy(position);
        const hit = this.pick(u.clientX, u.clientY);
        if (!hit) return;
        this.flight = null;
        const offset = this.camera.position.clone().sub(this.controls.target);
        this.controls.target.copy(hit);
        this.camera.position.copy(hit).add(offset);
        this.controls.update();
      };
      dom.addEventListener("pointerup", onUp);
    });
  }

  // The nearest visible surface or point under the pointer (client pixels).
  pick(x, y) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((x - r.left) / (r.width || 1)) * 2 - 1,
      -((y - r.top) / (r.height || 1)) * 2 + 1,
    );
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    this.raycaster.params.Points.threshold = 3;
    const hits = this.raycaster
      .intersectObject(this.world, true)
      .filter((h) => (h.object.isMesh || h.object.isPoints) && visibleUp(h.object));
    return hits.length ? hits[0].point : null;
  }

  // Look at a sphere (centre in µm, radius in the view's units) from *look*
  // (a direction from the centre towards the camera, z up), or from where
  // the camera looks now.
  frame(centre, radius, ms = 700, look = null) {
    const c = new THREE.Vector3(...this.toScene(centre));
    const dir = look ? new THREE.Vector3(...look) : this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() === 0) dir.set(0, -1, 0);
    dir.normalize();
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fit = radius / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2);
    const to = c.clone().addScaledVector(dir, fit * 1.02);
    const toUp = look ? upFor(dir) : this.camera.up.clone();
    this.camera.near = Math.max(fit / 1000, 0.05);
    this.camera.far = Math.max(fit * 20, 50000);
    this.camera.updateProjectionMatrix();
    if (ms <= 0) {
      this.controls.target.copy(c);
      this.camera.position.copy(to);
      this.camera.up.copy(toUp);
      this.camera.lookAt(c);
      return;
    }
    this.flight = {
      t0: null,
      ms,
      fromPos: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      fromUp: this.camera.up.clone(),
      toPos: to,
      toTarget: c,
      toUp,
    };
  }

  // The viewer's axis views: the sphere (centre in µm, radius) seen from
  // along +axis (sign 1) or −axis, z up for x and y, y up for z.
  axisView(axis, sign, centre, radius) {
    const look = { x: [sign, 0, 0], y: [0, sign, 0], z: [0, 0, sign] }[axis];
    this.frame(centre, radius, 0, look);
    if (axis === "z") {
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.controls.target);
    }
    this.controls.update();
  }

  fly(t) {
    const f = this.flight;
    if (!f) return;
    if (f.t0 === null) f.t0 = t;
    const u = Math.min(1, (t - f.t0) / f.ms);
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    this.camera.position.lerpVectors(f.fromPos, f.toPos, e);
    this.controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
    this.camera.up.lerpVectors(f.fromUp, f.toUp, e).normalize();
    if (u >= 1) this.flight = null;
  }
}

// The scale bar's length: the longest of 1, 2 or 5 times a power of ten that
// spans at most `max` pixels (so at least 0.4 of it).
export function niceLength(pxPerUnit, max = 140) {
  const most = max / pxPerUnit;
  const p = 10 ** Math.floor(Math.log10(most));
  const length = [5, 2, 1].map((m) => m * p).find((l) => l <= most * (1 + 1e-12));
  return { length, px: length * pxPerUnit };
}

// The scale bar, in the view's top-right corner: a length in x and y at the
// point the view turns round, and how much z is stretched.
function makeScaleBar(host) {
  const box = document.createElement("div");
  box.className = "scalebar";
  box.title = "Length in x and y at the centre of the view; nearer things look larger, farther ones smaller";
  const label = document.createElement("span");
  const bar = document.createElement("div");
  bar.className = "bar";
  const note = document.createElement("span");
  note.className = "note";
  box.append(label, bar, note);
  host.append(box);
  let last = "";
  return {
    update(pxPerUnit, stretch) {
      if (!Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return;
      const { length, px } = niceLength(pxPerUnit);
      const key = `${length}|${px.toFixed(1)}|${stretch}`;
      if (key === last) return;
      last = key;
      bar.style.width = `${px.toFixed(1)}px`;
      label.textContent = `${length.toLocaleString("en-US", { maximumSignificantDigits: 3 })} µm`;
      note.textContent = stretch === 1 ? "" : `z drawn ${stretch}×`;
    },
  };
}

function visibleUp(o) {
  for (let x = o; x; x = x.parent) if (!x.visible) return false;
  return true;
}

// z up, unless the camera looks straight down or up: then y up.
function upFor(dir) {
  return Math.abs(dir.z) > 0.999 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
}

// The viewer's orientation gizmo: X red, Y blue, Z green, turned with the
// camera, in a corner of the view.
function makeGizmo(host) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(GIZMO_SIZE, GIZMO_SIZE);
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.domElement.className = "gizmo";
  host.appendChild(renderer.domElement);
  const axis = (dir, color, label) => {
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color });
    const shaft = new THREE.CylinderGeometry(0.03, 0.03, 1, 8);
    shaft.translate(0, 0.5, 0);
    shaft.rotateX(Math.PI / 2);
    const s = new THREE.Mesh(shaft, mat);
    s.lookAt(dir);
    group.add(s);
    const tipGeo = new THREE.ConeGeometry(0.08, 0.2, 8);
    tipGeo.translate(0, 0.1, 0);
    tipGeo.rotateX(Math.PI / 2);
    const tip = new THREE.Mesh(tipGeo, mat);
    tip.position.copy(dir);
    tip.lookAt(dir.clone().multiplyScalar(2));
    group.add(tip);
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext?.("2d");
    if (ctx) {
      ctx.font = "bold 48px sans-serif";
      ctx.fillStyle = "#" + new THREE.Color(color).getHexString();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 32, 32);
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }),
      );
      sprite.position.copy(dir.clone().multiplyScalar(1.3));
      sprite.scale.set(0.4, 0.4, 1);
      group.add(sprite);
    }
    return group;
  };
  scene.add(axis(new THREE.Vector3(1, 0, 0), 0xff4444, "X"));
  scene.add(axis(new THREE.Vector3(0, 0, 1), 0x44ff44, "Z"));
  scene.add(axis(new THREE.Vector3(0, 1, 0), 0x4488ff, "Y"));
  return {
    render(main) {
      camera.position.set(0, 0, 3.5).applyQuaternion(main.quaternion);
      camera.up.copy(main.up);
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
    },
  };
}

// ── what a step draws ────────────────────────────────────────────────

// Positions that are drawn in the volume (raw) and, when *flat* is given,
// in the flat map; set(t) puts them t of the way from one to the other.
export class Morph {
  constructor(raw, flat, onChange = null) {
    this.raw = raw;
    this.flat = flat;
    this.attribute = new THREE.BufferAttribute(raw.slice(), 3);
    this.onChange = onChange;
    this.t = 0;
  }

  set(t) {
    if (!this.flat || t === this.t) return;
    this.t = t;
    const a = this.attribute.array;
    const { raw, flat } = this;
    for (let i = 0; i < a.length; i++) a[i] = raw[i] + t * (flat[i] - raw[i]);
    this.attribute.needsUpdate = true;
    this.onChange?.();
  }
}

let ROUND = null;

// A soft-edged disc, so that points are drawn round.
function roundSprite() {
  if (ROUND) return ROUND;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(32, 32, 28, 0, 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ROUND = new THREE.CanvasTexture(canvas);
  return ROUND;
}

let RING = null;

function ringSprite() {
  if (RING) return RING;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, 2 * Math.PI);
  ctx.lineWidth = 9;
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  RING = new THREE.CanvasTexture(canvas);
  return RING;
}

// Points of one colour, or a colour each (colors: Float32Array, linear RGB).
export function points(raw, flat, { color = null, colors = null, size = 2, opacity = 1, ring = false } = {}) {
  const morph = new Morph(raw, flat);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", morph.attribute);
  if (colors) g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const sprite = ring ? ringSprite() : roundSprite();
  const m = new THREE.PointsMaterial({
    size,
    sizeAttenuation: false,
    vertexColors: !!colors,
    color: colors ? 0xffffff : new THREE.Color(...color),
    map: sprite,
    // a fragment is kept by its alpha times the opacity
    alphaTest: sprite ? 0.5 * opacity : 0,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = opacity < 1 ? 2 : 1;
  return { object: p, morph };
}

// A height field on an nx × ny grid (row-major, x first): its vertices in
// the volume and in the flat map, a colour a vertex, and, every `every`
// vertices, grid lines in `line` colour. With `touches` (a vertex test),
// only the triangles and grid lines that touch a vertex passing it are drawn,
// or, with `beyond`, only those that touch none.
export function surface(
  nx,
  ny,
  raw,
  flat,
  colors,
  { every = 5, line = [1, 1, 1], lineOpacity = 0.35, touches = null, beyond = false } = {},
) {
  const drawn = (...ks) => !touches || ks.some(touches) !== beyond;
  const g = new THREE.BufferGeometry();
  const morph = new Morph(raw, flat, () => g.computeVertexNormals());
  g.setAttribute("position", morph.attribute);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const tri = [];
  for (let i = 0; i + 1 < nx; i++) {
    for (let j = 0; j + 1 < ny; j++) {
      const a = i * ny + j;
      const b = a + ny;
      if (drawn(a, b, a + 1, b + 1)) tri.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  g.setIndex(tri);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(
    g,
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  const lines = [];
  const pair = (a, b) => {
    if (drawn(a, b)) lines.push(a, b);
  };
  for (let i = 0; i < nx; i += every) {
    for (let j = 0; j + 1 < ny; j++) pair(i * ny + j, i * ny + j + 1);
  }
  for (let j = 0; j < ny; j += every) {
    for (let i = 0; i + 1 < nx; i++) pair(i * ny + j, (i + 1) * ny + j);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute("position", morph.attribute);
  lg.setIndex(lines);
  const grid = new THREE.LineSegments(
    lg,
    new THREE.LineBasicMaterial({
      color: new THREE.Color(...line),
      transparent: true,
      opacity: lineOpacity,
      depthWrite: false,
    }),
  );
  grid.frustumCulled = false;
  grid.renderOrder = 4;
  const group = new THREE.Group();
  group.add(mesh, grid);
  return { object: group, morph, mesh };
}

// Line segments (pairs of points), one colour or a colour a vertex.
export function segments(raw, flat, { color = null, colors = null, opacity = 1 } = {}) {
  const morph = new Morph(raw, flat);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", morph.attribute);
  if (colors) g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const m = new THREE.LineBasicMaterial({
    vertexColors: !!colors,
    color: colors ? 0xffffff : new THREE.Color(...color),
    transparent: opacity < 1,
    opacity,
  });
  const l = new THREE.LineSegments(g, m);
  l.frustumCulled = false;
  l.renderOrder = 5;
  return { object: l, morph };
}

// A vertical see-through cylinder from z0 to z1 round (x, y): its wall, its
// two rims and `lines` straight lines up its side.
export function cylinder(
  x,
  y,
  radius,
  z0,
  z1,
  color,
  { opacity = 0.12, lineOpacity = 0.5, lines = 12 } = {},
) {
  const g = new THREE.CylinderGeometry(radius, radius, z1 - z0, 48, 1, true);
  g.rotateX(Math.PI / 2);
  const wall = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(...color),
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  wall.position.set(x, y, (z0 + z1) / 2);
  wall.renderOrder = 6;
  const pairs = [];
  for (const z of [z0, z1]) {
    for (let k = 0; k < 48; k++) {
      const a = (2 * Math.PI * k) / 48;
      const b = (2 * Math.PI * (k + 1)) / 48;
      pairs.push(x + radius * Math.cos(a), y + radius * Math.sin(a), z);
      pairs.push(x + radius * Math.cos(b), y + radius * Math.sin(b), z);
    }
  }
  for (let k = 0; k < lines; k++) {
    const a = (2 * Math.PI * k) / lines;
    const [cx, cy] = [x + radius * Math.cos(a), y + radius * Math.sin(a)];
    pairs.push(cx, cy, z0, cx, cy, z1);
  }
  const outline = segments(Float32Array.from(pairs), null, { color, opacity: lineOpacity });
  const group = new THREE.Group();
  group.add(wall, outline.object);
  return group;
}

// A horizontal circle of `radius` at (x, y, z).
export function ring(x, y, z, radius, color, opacity = 0.6) {
  const pairs = [];
  for (let k = 0; k < 48; k++) {
    const a = (2 * Math.PI * k) / 48;
    const b = (2 * Math.PI * (k + 1)) / 48;
    pairs.push(x + radius * Math.cos(a), y + radius * Math.sin(a), z);
    pairs.push(x + radius * Math.cos(b), y + radius * Math.sin(b), z);
  }
  return segments(Float32Array.from(pairs), null, { color, opacity }).object;
}

// A horizontal disc at (x, y, z).
export function disc(x, y, z, radius, color, opacity = 0.7) {
  const g = new THREE.CircleGeometry(radius, 48);
  const m = new THREE.MeshBasicMaterial({
    color: new THREE.Color(...color),
    transparent: opacity < 1,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const d = new THREE.Mesh(g, m);
  d.position.set(x, y, z);
  d.renderOrder = 7;
  return d;
}
