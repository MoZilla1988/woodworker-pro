# Woodworker Pro

A browser-based 3D design tool for woodworking. Model your project as boards,
assemble them, and get dimensioned drawings and cut lists straight from the model.
It runs in Chrome, Safari, Edge or Firefox on Mac and Windows.

**Status: Phase 0 prototype.** See the roadmap below.

## What works today

- Add boards and type their length, width and thickness in inches (`23 1/2`, `3/4`, `1'6`) or metric (`19mm`).
- Switch the whole app between inches and millimetres.
- Stand boards up as side panels, backs or uprights, or turn them 90°.
- Move boards with the arrow handles; they snap to the faces of nearby boards and to the floor. Or type an exact position.
- A live cut list that groups identical parts, with plywood sheet estimates and solid-wood board feet.
- Export the cut list as CSV (opens in Excel or Numbers).
- Save and open projects as files; your work also autosaves in the browser.
- Undo and redo (Cmd+Z / Cmd+Shift+Z on Mac, Ctrl+Z / Ctrl+Y on Windows), duplicate (Cmd/Ctrl+D), delete (Delete key).

## Roadmap

| Phase | What it adds |
| --- | --- |
| 0. Prototype | Boards, move and snap, live cut list (this release) |
| 1. Part modeling | Sketches with arcs and circles, dimensions and constraints, holes, dados, rabbets, mortise and tenon, parameters |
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
`src/lib/cutlist.ts`. Phase 1 will add the OpenCascade kernel (via Replicad) for
real solid modeling.
