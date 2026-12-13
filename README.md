# Liquidworks

A browser-based 3D design tool for woodworking that works the SolidWorks way:
sketch, add features, put parts together with mates, then get drawings and cut
lists straight from the model. It runs in Chrome, Safari, Edge or Firefox on
Mac and Windows.

## What works today

**The screen** is laid out like SolidWorks: menu bar, CommandManager with tabs,
FeatureManager design tree, PropertyManager, ConfigurationManager, heads-up view
toolbar, confirmation corner and a status bar that says whether a sketch is
under, fully or over defined. Work in millimetres (MMGS) or inches (IPS).

**Parts**
- Sketch on the Front, Top or Right plane, on a plane you make, or on any face.
- Sketch tools: line, centreline, corner and centre rectangle, circle, ellipse, spline, slot, three kinds of arc, point, trim, offset, convert entities, mirror, construction geometry.
- Smart Dimension and relations (horizontal, vertical, coincident, parallel, perpendicular, equal, tangent, concentric, midpoint, collinear, symmetric, fix). Change a dimension and the sketch updates.
- Features: Extruded Boss/Base, Extruded Cut, Revolve, Sweep, Loft, Fillet, Chamfer, Shell, Hole Wizard, Linear and Circular Pattern, Mirror, reference planes.
- The feature tree lists every sketch and feature in order. Edit Sketch, Edit Feature, Suppress, Rename, Delete, drag the rollback bar, and the part rebuilds.
- Configurations and a design table: several sizes of one part in the same file.
- Materials, Measure, Mass Properties (volume, board feet, overall size).
- Draft (neutral plane, and Draft On/Off in Extrude), Rib and Dome.
- Surfaces tab: Extruded, Revolved and Planar Surface, Offset Surface, Trim Surface, Knit Surface and Thicken.
- Sketch Fillet, Sketch Chamfer and Polygon; the Selection Filter (keys X, E, V, F6) and Select Other (right-click a face).

**Assemblies**
- Insert Components, the first one is fixed (f); Move Component with collision stop.
- Mates: coincident, parallel, perpendicular, distance, angle, concentric, tangent, with aligned / anti-aligned.
- Sub-assemblies, new part in the context of an assembly, hardware library (screws, dowels, shelf pins, hinges, pulls, brackets).
- Interference Detection and Exploded View.
- Joinery: click two parts that touch and pick a joint from the library (dado, groove or rabbet, mortise and tenon, dowels, biscuits, through or half-blind dovetails, box joint, half lap, tongue and groove). Each part gets its half of the joint, the joint follows the parts when they move or change size, and tenon and tongue lengths are added to the cut list.
- Cut With Part: wherever one part runs into another, the second is cut to fit the first.

**Drawings**
- Sheets A4 to A0 and US sizes with a title block; Standard 3 View, Model View, Projected, Section and Detail views.
- Smart Dimension, Autodimension, Model Items, ordinate dimensions, centre marks and centrelines, notes, balloons and AutoBalloon, surface finish, weld, datum and geometric tolerance symbols.
- Bill of Materials and a woodworking Cut List table (length, width, thickness, material, quantity).
- Export the drawing as PDF or DXF; export a part outline as DXF for CNC.

**Files**
- Save and open projects, autosave in the browser, undo and redo.
- Import STEP; export STEP and STL; export the cut list as CSV.

## Not included

Stress analysis, sheet metal, weldments, mould tools, motion studies, rendering
and the programming interface from the SolidWorks introduction are outside what
a woodworking tool needs and are not built.

## For developers

```sh
npm install
npm run dev      # start at http://localhost:5173
npm test         # unit tests
npm run build    # type-check and build to dist/
```

Stack: React, TypeScript, Vite, Three.js, Replicad on OpenCascade (loaded only
when first needed). All lengths are stored in millimetres. `src/lib` holds the
pure, unit-tested logic (document model, sketch solver, feature builder, mates,
drawings, export); `src/app` holds the store and actions; `src/ui` the React
screen; `src/view3d` the 3D view.
