# Woodworker Pro

A browser-based 3D design tool for woodworking. Model your project as boards,
assemble them, and get dimensioned drawings and cut lists straight from the model.
It runs in Chrome, Safari, Edge or Firefox on Mac and Windows.

**Status: Phase 1 in progress** (sketch and extrude are in). See the roadmap below.

## What works today

- Add boards and type their length, width and thickness in inches (`23 1/2`, `3/4`, `1'6`) or metric (`19mm`).
- Switch the whole app between inches and millimetres.
- Stand boards up as side panels, backs or uprights, or turn them 90°.
- Move boards with the arrow handles; they snap to the faces of nearby boards and to the floor. Or type an exact position.
- **Rotate** (🔄 Rotate, or press R): turn a part, or a whole assembly as one, to any angle by dragging the red, green or blue ring (like SolidWorks' Rotate Component), with 5°/15°/45°/90° snaps, or type an angle and pick the axis. Sizes and the cut list never change when a part is turned.
- **Assemblies work like SolidWorks:** the first part is fixed (f) and the others float (-); Fix / Float any part. Mates move the floating part.
- **Push/pull a whole part:** select a part and drag one of its orange arrows to stretch that end, edge or face out or in; the other side stays put. It stops level with the faces of other parts, walls and the floor as it passes them ("Up to Right side"), so a vanity top can be pulled out to meet the far side panel. Then type an exact distance and press Enter. Mates, holes and the cut list follow the new size.
- **🔗 Mate** in the toolbar starts the Mate tool in the selected (or only) assembly, and makes an assembly if there is none. A part that is in no assembly yet joins it when you mate it.
- **Mates** hold parts together, or against a wall: two faces (face to face or flush, with a gap), two edges in line, or two corners together. A part that points the wrong way turns to line up. After each mate a mate toolbar lets you Flip it, set a gap, Undo it or press ✓ OK, and the Mate tool stays open for the next pair. Mates are listed in a Mates folder under each assembly and each part; point at or click one to see it in the view.
- **Sketch in free space on a plane:** the Front, Top and Right planes go through the origin, like SolidWorks. Click ✏ Sketch, click a plane, draw, then extrude it into a new part either way off the plane (pick its thickness and material). Make more planes with ▱ Plane: parallel to another plane at an offset, or on a face of a part (it follows the part).
- **Sub-assemblies:** drag an assembly onto another in the feature tree (or pick "Sits in") and it moves as one unit inside it. Mate any of its parts in the bigger assembly and the whole sub-assembly moves. 💾 Save assembly writes it to a file of its own; 📥 Insert assembly puts a saved assembly into this project or into the selected assembly. Copy an assembly with ⧉ Copy assembly (Cmd/Ctrl+D). The cut list shows where each part sits, e.g. "Vanity › Drawer".
- **Sketch on a face:** click ✏ Sketch (or press S), click any face of a board, and draw a rectangle or circle. Type exact positions and sizes.
- **Cut** a sketch into the board as a hole, pocket, dado, notch or cutout, to a depth or all the way through.
- **Extrude** a rectangle out of a face as a new board, like a rail or a leg.
- A live cut list that groups identical parts, notes holes and pockets, with plywood sheet estimates and solid-wood board feet.
- Export the cut list as CSV (opens in Excel or Numbers).
- Save and open projects as files; your work also autosaves in the browser.
- Undo and redo (Cmd+Z / Cmd+Shift+Z on Mac, Ctrl+Z / Ctrl+Y on Windows), duplicate (Cmd/Ctrl+D), delete (Delete key).

## Roadmap

| Phase | What it adds |
| --- | --- |
| 0. Prototype | Boards, move and snap, live cut list (done) |
| 1. Part modeling | Sketch on a face, extrude and cut; lines, arcs and rounded corners; repeat a shape in a row or grid; feature tree with editable cuts and extrudes; push/pull a sketch to cut or extrude (done); next: dimensions and constraints, dados, rabbets, mortise and tenon, parameters |
| 2. Assemblies | Reusable parts, sub-assemblies, mates, exploded view |
| 3. Drawings and cut lists | Auto views with dimensions, title block, PDF drawing package, DXF files for CNC |
| 4. Extras | Sheet layout optimizer, more joinery, hardware library, desktop app |

## For developers

```sh
npm install
npm run dev      # start at http://localhost:5173
npm test         # unit tests
npm run build    # type-check and build to dist/
```

Stack: React, TypeScript, Vite, Three.js via React Three Fiber. All lengths are
stored in millimetres (`src/lib/units.ts` parses and formats them). Every part is
a `Board` (`src/lib/model.ts`); the cut list is derived from boards in
`src/lib/cutlist.ts`. Sketch and cut math lives in `src/lib/faces.ts`; boards
with cuts are built as real solids by the OpenCascade kernel (via Replicad) in
`src/lib/geometry.ts`, which loads the ~20 MB kernel only when first needed.
