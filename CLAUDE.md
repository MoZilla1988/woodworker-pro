# Woodworker Pro

Browser-based woodworking CAD. The owner is not a programmer: explain changes in plain language.

- Lengths are always stored in millimetres; format for display only via `src/lib/units.ts`.
- Every part is a `Board` with length along the grain; the cut list depends on that.
- Must work on Mac and Windows: use Cmd on Mac and Ctrl on Windows for shortcuts, support trackpad and mouse.
- Keep logic in `src/lib` pure and unit-tested (`npm test`); React components live in `src/components`.
- Before a PR: `npm test` and `npm run build` must pass.
