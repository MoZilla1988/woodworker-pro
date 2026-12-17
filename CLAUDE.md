# Liquidworks

Browser-based woodworking CAD that works the SolidWorks way: sketch, add features, assemble with mates, make drawings and cut lists. The owner is not a programmer: explain changes in plain language.

- Lengths are always stored in millimetres; format for display only via `src/lib/units.ts`.
- A project (`src/lib/doc.ts`) holds documents: parts (an ordered feature list, rebuilt top to bottom by `src/lib/build.ts`), assemblies (components + mates, `src/lib/assembly.ts`) and drawings (`src/lib/drawing.ts`, `drawingView.ts`, `export2d.ts`).
- The cut list (`src/lib/bom.ts`) is derived from the built solids: the longest side of a part is its length.
- Solid geometry comes from Replicad on OpenCascade, loaded lazily (`src/lib/kernel.ts`). Kernel transforms consume the shape: clone first.
- Multibody parts: a boss with Merge result off (`ExtrudeFeature.merge === false`) stays its own solid body; the part's shape is then a compound, `BuiltPart.bodies` lists the bodies, the cut list gives each body its own row (`bodyRows` in `src/lib/bom.ts`), and Save Bodies (`src/app/bodyActions.ts`) copies them into separate parts in a new assembly.
- Weldments (`src/lib/weldment.ts` pure: profile library, corner cuts, cut list; `src/lib/weldbuild.ts` solids): structural members follow sketch lines, each member and plate stays its own body, and the weldment cut list comes from them.
- Appearances (`src/lib/appearance.ts` pure: library, paint colours, who wins; `src/view3d/appearanceMaterials.ts` textures painted in the browser, no image files): kept in one table on the project (`Project.appearances`), never on the parts, so changing a look does not rebuild a solid. A component's appearance beats the assembly's, which beats a face's, which beats the part's, which beats the material's.
- Mates (`src/lib/mateSpecs.ts` the list in SolidWorks groups and what each asks you to pick; solver in `src/lib/assembly.ts`): Width, Symmetric, Slot and Hinge carry extra selections in `Mate.a2`/`b2`; Lock and the motion mates (Gear, Rack Pinion, Screw, Linear Coupler) remember the components' starting poses in `Mate.ref`. A dragged component is solved last so what is mated to it follows.
- Must work on Mac and Windows: use Cmd on Mac and Ctrl on Windows for shortcuts, support trackpad and mouse.
- Keep logic in `src/lib` pure and unit-tested (`npm test`); store actions live in `src/app`, React components in `src/ui`, the 3D view in `src/view3d`.
- The screen follows SolidWorks naming (CommandManager, FeatureManager design tree, PropertyManager, ConfigurationManager). Keep feature names and tree order the SolidWorks way.
- Before a PR: `npm test` and `npm run build` must pass.
