# Interactive docs

<https://berenslab.github.io/pywarper/> walks through pywarper's pipeline on
[EyeWire II](https://eyewire.ai) (EW2) one call at a time: the starburst
cells, the columns the two bands are measured in, the gap, the bands, the ON
soma layer, the map, and a cell flattened through it, with a 3D view of what
each step measures and makes. GitHub Pages publishes this folder as it is
(branch `main`, folder `/docs`; `.nojekyll` keeps Jekyll out): `index.html`,
`style.css`, `js/` and the pre-built data in `data/`. Nothing is computed in
the browser beyond drawing; three.js comes from jsDelivr.

## Build the data

```bash
python docs/build.py SAC_ON_DIR SAC_OFF_DIR \
    --cell a17 path/to/720575940557511018/skeleton.npz "A17 large amacrine cell" \
    --cell on-sac SAC_ON_DIR/720575940568678897/skeleton.npz "ON SAC at the rim"
```

`SAC_ON_DIR` and `SAC_OFF_DIR` hold one skeliner skeleton per SAC at
`{id}/skeleton.npz` (`--pattern` for another layout). The build runs
`load_cells`, `fit_bands`, `soma_layer` and `build_map`, repeats the steps
inside `fit_bands` one at a time and stops unless they give the same bands,
flattens each `--cell` (a short name, its skeleton, its name on the page; its
ID is the name of the skeleton's folder), and writes `data/scene.json` +
`scene.bin` (gzipped arrays, about 4 MB). It takes about a minute. The first
cell is the page's default; with more than one, the page offers a menu
(`?cell=<name>`).

## Check it

```bash
deno run --allow-read --allow-env --config docs/deno.json docs/check.js
```

reads the data as the page does, fills the text, builds every step's layers
with three.js (no renderer), draws the depth profile, and lists anything
missing, not finite or outside the volume, and any sentence that refers to
something a reader of the page cannot see. It cannot show what the page looks
like.

## Look at it before it is published

A browser does not let a page opened from disk (`file://`) read its data
files, so locally it needs any static file server:

```bash
python -m http.server -d docs 8000   # then open http://localhost:8000
```
