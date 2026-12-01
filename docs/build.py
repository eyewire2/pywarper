"""Build the data the walkthrough (``docs/index.html``) draws.

Runs pywarper's EW2 pipeline on the SAC skeletons one call at a time: the
cells, the columns ``layers.fit_bands`` measures the bands in, the gap, the
bands, the ON soma layer and the map. Inside ``fit_bands`` it repeats each step
on its own and stops unless the bands they give are exactly the call's. Then it
flattens the example cells through the map.

Written to ``OUT/``:

- ``scene.json`` — the numbers the text quotes, what each call printed, the
  example columns and cells, and where each array lies in the bundle;
- ``scene.bin`` — the arrays, gzipped: a sample of the SAC nodes and every
  soma, in the volume and flattened; per column of the lattice, each band's
  median, deciles, node count and state, and the gap; the bands, the soma layer
  and the volume's z bounds on a 10 µm display grid, in the volume and
  flattened, with the map's length scale; the pins; the example columns' nodes;
  the example cells.

Usage::

    python docs/build.py ON_DIR OFF_DIR --cell SLUG SKELETON LABEL [--cell ...]

``ON_DIR`` and ``OFF_DIR`` hold one skeleton per SAC at ``--pattern``
(``{id}/skeleton.npz``). Each ``--cell`` is a cell to flatten, its ID the name of
its skeleton's folder; the first is the page's default, and with more than one
the page offers a menu.
"""

from __future__ import annotations

import argparse
import contextlib
import datetime
import gzip
import io
import json
import sys
from pathlib import Path

import numpy as np
import skeliner as sk

import pywarper
from pywarper import layers, warpers
from pywarper.surface import _anchor_lines, map_distortion

#: SAC nodes drawn per band.
DRAWN = {"on": 60_000, "off": 40_000}
#: Spacing of the display grid the surfaces are drawn on, µm.
GRID = 10
#: A soma within this of a z bound reaches it, µm.
TOUCH = 0.5
#: Column states, as the page reads them.
EMPTY, HELD, CUT, THIN = 0, 1, 2, 3
#: int16 code for "no value" in arrays of hundredths of a µm.
NAN16 = -32768


# ── running the steps ─────────────────────────────────────────────────


def logged(fn, *args, **kwargs):
    """``fn(*args, **kwargs)`` and what it printed, which is echoed too."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        out = fn(*args, **kwargs)
    text = buf.getvalue()
    sys.stdout.write(text)
    return out, text.rstrip("\n")


def printed(*values) -> str:
    """What ``print(*values)`` writes, echoed."""
    text = " ".join(str(v) for v in values)
    print(text)
    return text


def fit_bands_in_steps(on: layers.Cells, off: layers.Cells, bands: layers.Bands):
    """``fit_bands(on, off)`` one step at a time, with the settings `bands`
    records; stops unless the bands come out the same. Returns the lattice,
    each band's column statistics and state, and the gap per column."""
    s = bands.summary["settings"]
    xg, yg = layers._lattice(bands.bounds, s["spacing"])
    xx, yy = np.meshgrid(xg, yg, indexing="ij")
    stats, state, typical = {}, {}, {}
    observed = {}
    for name, cells in (("on", on), ("off", off)):
        stats[name] = layers._column_stats(cells.nodes, xg, yg, s["spacing"])
        held, cut, thin, typical[name] = layers._observed(
            stats[name], bands.volume_z, s["clip_margin"], s["min_fill"]
        )
        st = np.full(held.shape, EMPTY, dtype=np.uint8)
        st[held], st[cut], st[thin] = HELD, CUT, THIN
        state[name], observed[name] = st, held

    both = observed["on"] & observed["off"]
    measured = (stats["off"]["median"] - stats["on"]["median"])[both]
    gap_columns = np.empty(xx.shape)
    gap_columns[both] = measured
    gap_columns[~both] = layers._neighbour_median(
        np.column_stack([xx[~both], yy[~both]]),
        np.column_stack([xx[both], yy[both]]),
        measured,
        s["neighbours"],
    )
    gap = layers._fit(
        xx.ravel(), yy.ravel(), gap_columns.ravel(), bands.bounds, s["smoothness"]
    )
    either = observed["on"] | observed["off"]
    on_columns = np.where(
        observed["on"], stats["on"]["median"], stats["off"]["median"] - gap_columns
    )
    on_height = layers._fit(
        xx[either], yy[either], on_columns[either], bands.bounds, s["smoothness"]
    )
    if not (
        np.array_equal(on_height, bands.on.height)
        and np.array_equal(on_height + gap, bands.off.height)
    ):
        sys.exit("the steps one at a time do not give fit_bands' bands")
    return xg, yg, stats, state, typical, gap_columns


# ── encoding ──────────────────────────────────────────────────────────


class Bundle:
    """Arrays laid end to end, each at a multiple of 4 bytes."""

    def __init__(self):
        self.parts: list[bytes] = []
        self.index: dict[str, dict] = {}
        self.size = 0

    def add(self, name: str, arr, **meta) -> None:
        arr = np.ascontiguousarray(arr)
        arr = arr.astype(arr.dtype.newbyteorder("<"), copy=False)
        pad = -self.size % 4
        if pad:
            self.parts.append(b"\0" * pad)
            self.size += pad
        self.index[name] = {
            "offset": self.size,
            "dtype": arr.dtype.name,
            "length": int(arr.size),
            **meta,
        }
        data = arr.tobytes()
        self.parts.append(data)
        self.size += len(data)

    def add_xyz(self, name: str, xyz: np.ndarray) -> None:
        """(n, 3) positions as uint16 per axis, row by row, each axis over its
        own range; the page reads ``lo + q * step``."""
        xyz = np.asarray(xyz, dtype=float)
        lo = xyz.min(axis=0)
        span = xyz.max(axis=0) - lo
        step = np.where(span > 0, span / 65535, 1.0)
        q = np.rint((xyz - lo) / step).astype(np.uint16)
        self.add(name, q, lo=lo.tolist(), step=step.tolist())

    def add_um16(self, name: str, values: np.ndarray) -> None:
        """Values in µm as int16 hundredths, :data:`NAN16` where there is none."""
        v = np.asarray(values, dtype=float)
        ok = np.isfinite(v)
        if np.abs(v[ok]).max(initial=0.0) >= 327.0:
            raise ValueError(f"{name}: a value does not fit int16 hundredths.")
        out = np.full(v.shape, NAN16, dtype=np.int16)
        out[ok] = np.rint(v[ok] * 100).astype(np.int16)
        self.add(name, out)

    def write(self, path: Path) -> int:
        data = gzip.compress(b"".join(self.parts), compresslevel=9, mtime=0)
        path.write_bytes(data)
        return len(data)


def rounded(value, digits: int = 4):
    """Floats to `digits` significant digits, through dicts and lists."""
    if isinstance(value, dict):
        return {k: rounded(v, digits) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [rounded(v, digits) for v in value]
    if isinstance(value, (float, np.floating)):
        return float(f"{float(value):.{digits}g}") if np.isfinite(value) else None
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.ndarray):
        return rounded(value.tolist(), digits)
    return value


# ── what the page shows ───────────────────────────────────────────────


def example_columns(xg, yg, stats, state, typical, settings, volume_z) -> list[dict]:
    """Three columns worth a close look: one that holds both bands, one where a
    z bound cuts off the OFF band, one with too few OFF nodes; each with the
    ON band held."""
    xx, yy = np.meshgrid(xg, yg, indexing="ij")
    on_held = state["on"] == HELD
    cnt_on, cnt_off = stats["on"]["count"], stats["off"]["count"]

    def nearest(mask, x, y):
        d = np.where(mask, np.hypot(xx - x, yy - y), np.inf)
        return np.unravel_index(np.argmin(d), d.shape)

    both = on_held & (state["off"] == HELD)
    full = (
        both
        & (np.abs(cnt_on / typical["on"] - 1) < 0.1)
        & (np.abs(cnt_off / typical["off"] - 1) < 0.1)
    )
    picks = [
        ("holds both bands", nearest(full, xx[both].mean(), yy[both].mean())),
    ]
    cut = on_held & (state["off"] == CUT)
    if cut.any():
        i, j = np.unravel_index(np.argmax(np.where(cut, cnt_off, -1)), cut.shape)
        at_top = stats["off"]["high"][i, j] > volume_z[1] - settings["clip_margin"]
        bound = "top" if at_top else "bottom"
        picks.append((f"the {bound} bound cuts off the OFF band", (i, j)))
    thin = on_held & (state["off"] == THIN)
    if thin.any():
        counts = cnt_off[thin]
        middle = np.sort(counts)[len(counts) // 2]
        pick = np.flatnonzero(thin.ravel() & (cnt_off.ravel() == middle))[0]
        picks.append(("too few OFF nodes", np.unravel_index(pick, thin.shape)))

    out = []
    for label, (i, j) in picks:
        entry = {"label": label, "i": int(i), "j": int(j)}
        entry["x"], entry["y"] = float(xg[i]), float(yg[j])
        for name in ("on", "off"):
            st = stats[name]
            entry[name] = {
                "median": st["median"][i, j],
                "low": st["low"][i, j],
                "high": st["high"][i, j],
                "count": int(st["count"][i, j]),
                "state": int(state[name][i, j]),
                "needed": float(settings["min_fill"] * typical[name]),
            }
        out.append(entry)
    return out


def block_nodes(
    cells: layers.Cells, x: float, y: float, spacing: float
) -> tuple[np.ndarray, np.ndarray]:
    """Every node in the column at lattice point (x, y) or in one of the eight
    round it, and whether it is in the middle one; a column is every node within
    `spacing` of its point sideways, as ``fit_bands`` counts it."""
    n = cells.nodes
    reach = 2 * spacing
    near = n[(np.abs(n[:, 0] - x) <= reach) & (np.abs(n[:, 1] - y) <= reach)]
    inside = np.zeros(len(near), dtype=bool)
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            dx = near[:, 0] - (x + di * spacing)
            dy = near[:, 1] - (y + dj * spacing)
            inside |= dx * dx + dy * dy <= spacing * spacing
    dx, dy = near[:, 0] - x, near[:, 1] - y
    middle = dx * dx + dy * dy <= spacing * spacing
    return near[inside], middle[inside]


def pins(mapping: dict) -> tuple[np.ndarray, np.ndarray]:
    """The pinned lattice vertices of the ON band: where they are on the band,
    and where the map puts them."""
    sx = np.asarray(mapping["sampled_x_idx"])
    sy = np.asarray(mapping["sampled_y_idx"])
    m, n = len(sx), len(sy)
    rows, cols = [0, m - 1, m - 1, 0], [0, n - 1, 0, n - 1]
    if int(mapping["n_anchors"]) != 4:
        for c in _anchor_lines(n, int(mapping["n_anchors"])):
            rows += [0, m - 1]
            cols += [c, c]
        for r in _anchor_lines(m, int(mapping["n_anchors"])):
            rows += [r, r]
            cols += [0, n - 1]
    rows, cols = np.asarray(rows), np.asarray(cols)
    height = np.asarray(mapping["on_sac_surface"])[sx[rows], sy[cols]]
    raw = np.column_stack([sx[rows], sy[cols], height]).astype(float)
    flat = np.asarray(mapping["mapped_on"])[rows + cols * m]
    return raw, flat


# ── main ──────────────────────────────────────────────────────────────


def build(args) -> None:
    logs: dict[str, str] = {}
    pattern = args.pattern

    on = layers.load_cells(args.on, pattern)
    off = layers.load_cells(args.off, pattern)
    logs["load_cells"] = "\n".join(
        [
            printed(f"{len(on)} ON cells, {len(on.nodes):,} nodes"),
            printed(f"{len(off)} OFF cells, {len(off.nodes):,} nodes"),
        ]
    )

    bands = layers.fit_bands(on, off)
    logs["fit_bands"] = printed(layers.report(bands))
    settings = bands.summary["settings"]
    xg, yg, stats, state, typical, gap_columns = fit_bands_in_steps(on, off, bands)
    print("the steps one at a time give fit_bands' bands")

    on_soma = layers.soma_layer("on_soma", on, bands)
    logs["soma_layer"] = printed(layers.report(bands, [on_soma]))

    mapping, logs["build_map"] = logged(
        layers.build_map, bands, [on_soma], verbose=True
    )
    logs["build_map"] += "\n" + printed(layers.report(bands, [on_soma], mapping))
    budget = map_distortion(mapping, bands.tissue)
    probe = np.full((1, 3), 600.0)
    _, med_on, med_off = warpers.warp_nodes(probe, mapping)

    def warp(points: np.ndarray) -> np.ndarray:
        return warpers.warp_nodes(np.asarray(points, dtype=float), mapping)[0]

    def depth(w: np.ndarray) -> np.ndarray:
        return layers.OFF_DEPTH * (np.asarray(w) - med_on) / (med_off - med_on)

    bundle = Bundle()
    bottom, top = bands.volume_z

    # the SAC nodes, a sample of each band
    rng = np.random.default_rng(0)
    parts = []
    for kind, (name, cells) in enumerate((("on", on), ("off", off))):
        pick = rng.choice(len(cells.nodes), min(DRAWN[name], len(cells.nodes)), False)
        parts.append((cells.nodes[pick], np.full(len(pick), kind, dtype=np.uint8)))
    nodes = np.concatenate([p[0] for p in parts])
    bundle.add_xyz("nodes_raw", nodes)
    bundle.add_xyz("nodes_flat", warp(nodes))
    bundle.add("nodes_kind", np.concatenate([p[1] for p in parts]))

    # every soma; the ON somata by what the soma layer made of them
    somata, soma_kind, soma_flag, soma_ext = [], [], [], []
    used = set(on_soma.summary["cell_ids"])
    for kind, cells in enumerate((on, off)):
        has = np.isfinite(cells.soma).all(axis=1) & np.isfinite(cells.soma_extent)
        xyz = cells.soma[has]
        flag = np.zeros(len(xyz), dtype=np.uint8)
        if kind == 0:
            level = layers._on_level(layers._relative(xyz, bands)[0])
            kept = np.isin(cells.ids[has], list(used))
            flag[level & ~kept] = 1  # no room for the layer
            flag[~level] = 2  # off the population's level
        somata.append(xyz)
        soma_kind.append(np.full(len(xyz), kind, dtype=np.uint8))
        soma_flag.append(flag)
        soma_ext.append(cells.soma_extent[has])
    somata, soma_ext = np.concatenate(somata), np.concatenate(soma_ext)
    soma_kind, soma_flag = np.concatenate(soma_kind), np.concatenate(soma_flag)
    bundle.add("soma_raw", somata.astype(np.float32))
    bundle.add("soma_flat", warp(somata).astype(np.float32))
    bundle.add("soma_kind", soma_kind)
    bundle.add("soma_flag", soma_flag)
    reaches_top = somata[:, 2] + soma_ext > top - TOUCH

    # the columns: each band's median and state, and the gap
    for name in ("on", "off"):
        st = stats[name]
        bundle.add_um16(f"col_{name}_median", st["median"].ravel())
        bundle.add(f"col_{name}_state", state[name].ravel())
    bundle.add_um16("col_gap", gap_columns.ravel())
    both = (state["on"] == HELD) & (state["off"] == HELD)
    measured = gap_columns[both]

    # the example columns, the eight round each, and every node in them
    examples = example_columns(xg, yg, stats, state, typical, settings, bands.volume_z)
    for k, ex in enumerate(examples):
        got = [block_nodes(c, ex["x"], ex["y"], settings["spacing"]) for c in (on, off)]
        bundle.add(
            f"example{k}_nodes", np.concatenate([g[0] for g in got]).astype(np.float32)
        )
        kind = np.repeat([0, 1], [len(g[0]) for g in got]).astype(np.uint8)
        bundle.add(f"example{k}_kind", kind)
        middle = np.concatenate([g[1] for g in got]).astype(np.uint8)
        bundle.add(f"example{k}_middle", middle)

    # the surfaces on the display grid, in the volume and flattened
    xs = np.arange(0, bands.on.height.shape[0], GRID)
    ys = np.arange(0, bands.on.height.shape[1], GRID)
    ix, iy = np.meshgrid(xs, ys, indexing="ij")
    gx, gy = ix.ravel().astype(float), iy.ravel().astype(float)
    sheets = {
        "on": bands.on.height[ix, iy].ravel(),
        "off": bands.off.height[ix, iy].ravel(),
        "soma": on_soma.height[ix, iy].ravel(),
        "top": np.full(gx.shape, top),
        "bottom": np.full(gx.shape, bottom),
    }
    for name, z in sheets.items():
        if name not in ("top", "bottom"):
            bundle.add(f"grid_{name}", z.astype(np.float32))
        bundle.add(
            f"grid_{name}_flat", warp(np.column_stack([gx, gy, z])).astype(np.float32)
        )
    flags = (
        bands.tissue[ix, iy].astype(np.uint8)
        | bands.on.observed[ix, iy].astype(np.uint8) << 1
        | bands.off.observed[ix, iy].astype(np.uint8) << 2
        | on_soma.observed[ix, iy].astype(np.uint8) << 3
    )
    bundle.add("grid_flags", flags.ravel())
    jump = int(mapping["conformal_jump"])

    pin_raw, pin_flat = pins(mapping)
    bundle.add("pins_raw", pin_raw.astype(np.float32))
    pin_flat = np.column_stack([pin_flat, np.full(len(pin_flat), med_on)])
    bundle.add("pins_flat", pin_flat.astype(np.float32))

    # the example cells
    cells_meta = []
    for k, (slug, path, label) in enumerate(args.cell):
        skel = sk.io.load_skeleton(path)
        skel.convert_unit("um")
        flat, log = logged(warpers.warp_skeleton, skel, mapping, verbose=True)
        prof = flat.extra["z_profiles"]["length"]
        coverage = warpers.get_coverage(flat, prof["extent"])
        cell_logs = {
            "warp_skeleton": log,
            "z_profile": printed(prof["hdr"]),
            "get_coverage": printed({key: round(v, 3) for key, v in coverage.items()}),
        }
        raw = np.asarray(skel.nodes, dtype=float)
        warped = np.asarray(flat.extra["prenormed_nodes"], dtype=float)
        bundle.add(f"cell{k}_raw", raw.astype(np.float32))
        bundle.add(f"cell{k}_flat", warped.astype(np.float32))
        bundle.add(f"cell{k}_edges", np.asarray(skel.edges, dtype=np.uint32))
        bundle.add(f"cell{k}_cover", flat.extra["coverage"]["depth"].astype(np.float32))
        d = np.asarray(flat.nodes)[:, 2]
        cells_meta.append(
            {
                "slug": slug,
                "label": label,
                "id": Path(path).parent.name,
                "nodes": len(raw),
                # a skeleton's first node is its soma, when it has one
                "soma_depth": float(d[0]) if skel.soma is not None else None,
                "raw_z": np.percentile(raw[:, 2], [1, 50, 99]).tolist(),
                "depth": np.percentile(d, [1, 50, 99]).tolist(),
                "extent_xy": [np.ptp(raw[:, 0]), np.ptp(raw[:, 1])],
                "profile": {
                    "x": prof["x"],
                    "length": prof["distribution"],
                    "histogram": prof["histogram"],
                    "extent": prof["extent"],
                    "bin_size": prof["bin_size"],
                    "hdr": [h.tolist() for h in prof["hdr"]],
                    "peak": float(prof["x"][np.argmax(prof["distribution"])]),
                },
                "coverage": coverage,
                "logs": cell_logs,
            }
        )

    lengths = {n: budget[n]["summary"] for n in ("on", "off")}
    gap_s = bands.summary["gap_um"]
    tissue = bands.tissue
    soma_s = on_soma.summary
    counts = {
        "on_cells": len(on),
        "off_cells": len(off),
        "on_nodes": len(on.nodes),
        "off_nodes": len(off.nodes),
        "drawn": {name: len(p[0]) for name, p in zip(("on", "off"), parts)},
        "on_somata": int((soma_kind == 0).sum()),
        "off_somata": int((soma_kind == 1).sum()),
        "off_somata_top": int((reaches_top & (soma_kind == 1)).sum()),
        "lattice": [len(xg), len(yg)],
        "states": {
            n: {
                k: int((state[n] == v).sum())
                for k, v in (
                    ("empty", EMPTY),
                    ("held", HELD),
                    ("cut", CUT),
                    ("thin", THIN),
                )
            }
            for n in ("on", "off")
        },
        "typical": typical,
        "columns": bands.summary["columns"],
        "gap": {
            "measured": int(both.sum()),
            "carried": int((~both).sum()),
            "median": float(np.median(measured)),
            "p5": gap_s["p5"],
            "p95": gap_s["p95"],
            "min_over_map": gap_s["min_over_map"],
            "max_over_map": gap_s["max_over_map"],
        },
        "tissue_share": float(tissue.mean()),
        "on_z": np.percentile(bands.on.height[tissue], [1, 50, 99]).tolist(),
        "observed": {
            "on": float(bands.on.observed[tissue].mean()),
            "off": float(bands.off.observed[tissue].mean()),
            "soma": float(on_soma.observed[tissue].mean()),
        },
        "soma_layer": {
            "depth": on_soma.depth,
            "used": soma_s["samples_used"],
            "no_room": soma_s["samples_without_room"],
            "off_level": soma_s["samples_off_level"],
            "room_above": soma_s["room_needed_above_um"],
            "room_below": soma_s["room_needed_below_um"],
            "field": [soma_s["depth_min_in_tissue"], soma_s["depth_max_in_tissue"]],
            "settings": soma_s["settings"],
        },
        "map": {
            "jump": jump,
            "anchors": int(mapping["n_anchors"]),
            "vertices": [len(mapping["sampled_x_idx"]), len(mapping["sampled_y_idx"])],
            "length": lengths,
            "med_on": med_on,
            "med_off": med_off,
        },
    }
    grid_top = depth(np.asarray(warp(np.column_stack([gx, gy, sheets["top"]])))[:, 2])
    grid_bottom = depth(
        np.asarray(warp(np.column_stack([gx, gy, sheets["bottom"]])))[:, 2]
    )
    inside = bands.tissue[ix, iy].ravel()
    counts["bounds_depth"] = {
        "top": np.percentile(grid_top[inside], [1, 50, 99]).tolist(),
        "bottom": np.percentile(grid_bottom[inside], [1, 50, 99]).tolist(),
    }

    meta = {
        "source": args.source,
        "pywarper": pywarper.__version__,
        "skeliner": sk.__version__,
        "built": datetime.date.today().isoformat(),
        "units": "µm",
        "bounds": list(bands.bounds),
        "volume_z": list(bands.volume_z),
        "depths": {"on": layers.ON_DEPTH, "off": layers.OFF_DEPTH},
        "settings": settings,
        "columns_grid": {
            "x0": float(xg[0]),
            "step": float(settings["spacing"]),
            "nx": len(xg),
            "ny": len(yg),
        },
        "grid": {"x0": 0.0, "step": float(GRID), "nx": len(xs), "ny": len(ys)},
        "counts": counts,
        "examples": examples,
        "cells": cells_meta,
        "logs": logs,
    }

    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    size = bundle.write(out / "scene.bin")
    # the arrays' offsets and quantisation steps exactly as written
    meta = rounded(meta, 6) | {"arrays": bundle.index}
    (out / "scene.json").write_text(
        json.dumps(meta, separators=(",", ":"), ensure_ascii=False)
    )
    print(f"{out}: scene.bin {size / 1e6:.2f} MB (gzip)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("on", type=Path, help="folder of the ON SAC skeletons")
    ap.add_argument("off", type=Path, help="folder of the OFF SAC skeletons")
    ap.add_argument(
        "--pattern",
        default="{id}/skeleton.npz",
        help="where one cell's skeleton lies in a folder, {id} for its ID",
    )
    ap.add_argument(
        "--cell",
        nargs=3,
        action="append",
        required=True,
        metavar=("SLUG", "SKELETON", "LABEL"),
        help="a cell to flatten: a short name, its skeleton, its name on the page",
    )
    ap.add_argument("--source", default="EyeWire II", help="where the data come from")
    ap.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).parent / "data",
        help="where scene.json and scene.bin go (default: data/ beside this)",
    )
    build(ap.parse_args())


if __name__ == "__main__":
    main()
