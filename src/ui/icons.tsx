// Small line icons for the toolbars and the feature tree.

const P: Record<string, string> = {
  // sketch
  sketch: 'M4 20h16M6 17l9-11 3 2.5-9 11H6z',
  exitSketch: 'M4 20h10M6 17l9-11 3 2.5-9 11H6zM16 16l5 5M21 16l-5 5',
  dimension: 'M4 6v12M20 6v12M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3',
  line: 'M5 19L19 5M5 19h.01M19 5h.01',
  centerline: 'M4 20l3-3M9 15l2-2M13 11l3-3M18 6l2-2',
  rect: 'M4 7h16v10H4z',
  centerRect: 'M4 7h16v10H4zM4 7l16 10M20 7L4 17',
  circle: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 12h.01',
  arc3: 'M4 17A9 9 0 0 1 20 17M4 17h.01M20 17h.01M12 8h.01',
  tangentArc: 'M4 19h7a8 8 0 0 0 8-8V5',
  centerArc: 'M12 18h.01M5 18A7 7 0 0 1 12 11M12 18l-7 0M12 18V11',
  ellipse: 'M12 12m-9 0a9 5 0 1 0 18 0a9 5 0 1 0-18 0',
  spline: 'M3 16c4-12 6 8 10-2s5-6 8-8',
  slot: 'M8 8h8a4 4 0 0 1 0 8H8a4 4 0 0 1 0-8z',
  point: 'M12 8v8M8 12h8',
  trim: 'M4 20L20 4M4 4l6 6M14 14l6 6',
  convert: 'M4 4h10v10H4zM10 10h10v10H10z',
  offset: 'M4 4h16v16H4zM8 8h8v8H8z',
  mirror: 'M12 3v18M9 7L4 17h5zM15 7l5 10h-5z',
  construction: 'M4 20L20 4M4 12h3M10 12h4M17 12h3',
  relation: 'M5 12h14M8 8v8M16 8v8',
  // features
  extrude: 'M4 14l8 4 8-4-8-4zM4 14V9l8-4 8 4v5M12 10V5M12 18v-4',
  cut: 'M3 8l9-4 9 4v9l-9 4-9-4zM8 10l4 2 4-2-4-2zM8 10v4l4 2v-4',
  revolve: 'M12 3v18M12 6c5 0 7 2 7 6s-2 6-7 6M16 4a9 4 0 0 1 3 2',
  sweep: 'M4 18c0-9 7-12 14-12M4 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M18 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  loft: 'M5 20h14L15 4H9zM9 4h6M7 12h10',
  shell: 'M4 6h16v13H4zM7 6v10h10V6',
  fillet: 'M4 20V10a6 6 0 0 1 6-6h10M4 20h16V4',
  chamfer: 'M4 20V10l6-6h10v16z',
  lpattern: 'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h6v6h-6z',
  cpattern: 'M12 5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M5 14m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M19 14m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 20m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  plane: 'M3 16l6-9h12l-6 9z',
  hole: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  thin: 'M4 18V8l8-4 8 4v10M7 18V10l5-2.5 5 2.5v8',
  origin: 'M12 3v18M3 12h18M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  equations: 'M5 4h12M5 4l7 8-7 8h12M15 9h5M15 15h5',
  // sheet metal
  sheetMetal: 'M3 15l9-5 9 5-9 5zM3 15v2l9 5 9-5v-2',
  baseFlange: 'M3 14l9-5 9 5-9 5zM3 14v1.5l9 5 9-5V14',
  tab: 'M3 14l9-5 9 5-9 5zM9 10.5l3-1.7 3 1.7-3 1.7z',
  edgeFlange: 'M3 16l9 5 9-5M3 16V6l1.5-.8V15M3 16l9 5V11',
  miterFlange: 'M4 18l8 3 8-3M4 18V8M20 18V8M4 8l2 1.5M20 8l-2 1.5',
  hem: 'M3 17h14a3 3 0 0 0 0-6H8M3 19h14a5 5 0 0 0 0-10H8',
  jog: 'M3 18h6c2 0 2-8 4-8h8M3 20h6c3 0 3-8 5-8h7',
  sketchedBend: 'M3 18h9l8-12M3 20h10l8-12M12 4v18',
  unfold: 'M3 16h18M3 18h18M7 12l-4 4M21 12l-4 4M12 4v8M9 7l3-3 3 3',
  fold: 'M3 18h18M3 18V8M21 18V8M12 12V4M9 9l3 3 3-3',
  flatPattern: 'M3 9h18v8H3zM8 9v8M16 9v8',
  breakCorner: 'M4 20V9l5-5h11v16z',
  closedCorner: 'M4 20V6M4 20h14M8 16V6M8 16h10M4 6h4M18 20v-4',
  import: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  // assembly
  insert: 'M4 8l8-4 8 4v8l-8 4-8-4zM12 12v8M4 8l8 4 8-4M18 2v6M15 5h6',
  mate: 'M6 15l5-5M9 6l-5 5 9 9 5-5M15 4l5 5-3 3-5-5z',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3',
  rotate: 'M20 12a8 8 0 1 1-3-6.2M20 4v5h-5',
  explode: 'M12 3v5M12 16v5M3 12h5M16 12h5M9 9h6v6H9z',
  interference: 'M3 6h11v11H3zM10 10h11v11H10z',
  part: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  assembly: 'M3 9l5-2.5L13 9v5l-5 2.5L3 14zM11 13l5-2.5 5 2.5v5l-5 2.5-5-2.5z',
  drawing: 'M4 4h16v16H4zM7 8h5v4H7zM14 8h3M14 11h3M7 16h10',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 6l4 1-3 13-4-1z',
  editPart: 'M4 8l8-4 8 4v8l-8 4-8-4zM9 15l6-6 2 2-6 6H9z',
  // evaluate
  measure: 'M3 15L15 3l6 6L9 21zM7 13l2 2M10 10l2 2M13 7l2 2',
  mass: 'M12 4m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 8h10l3 12H4z',
  cutlist: 'M4 4h16v16H4zM4 9h16M4 14h16M10 4v16',
  section: 'M4 8l8-4 8 4v8l-8 4-8-4zM12 4v16',
  table: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14M15 5v14',
  // drawing
  view3: 'M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3z',
  modelView: 'M4 5h16v14H4zM8 15l4-6 4 6z',
  projected: 'M3 8h7v8H3zM14 8h7v8h-7zM10 12h4',
  sectionView: 'M12 3v18M4 7h5v10H4zM15 7h5v10h-5zM12 5h3M12 19h3',
  detail: 'M9 9m-5 0a5 5 0 1 0 10 0a5 5 0 1 0-10 0M17 17m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  note: 'M5 19L12 5l7 14M8 14h8',
  balloon: 'M15 9m-5 0a5 5 0 1 0 10 0a5 5 0 1 0-10 0M11 12l-7 8',
  autoBalloon: 'M8 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0M17 16m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  modelItems: 'M4 18h16M4 18v-4M20 18v-4M6 8l6-4 6 4v4H6z',
  centermark: 'M12 4v16M4 12h16M12 12m-5 0a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
  finish: 'M4 8l5 10L20 4M4 8h5',
  datum: 'M5 4h14v10H5zM12 14v3M8 20h8l-4-3z',
  gtol: 'M3 8h18v8H3zM9 8v8M15 8v8',
  weld: 'M3 16h12M15 16l5-8M7 16l3-5 3 5',
  pdf: 'M6 3h9l4 4v14H6zM15 3v4h4M9 13h6M9 17h6',
  // misc
  check: 'M4 13l5 5L20 6',
  x: 'M5 5l14 14M19 5L5 19',
  undo: 'M4 9h10a6 6 0 0 1 0 12H8M4 9l5-5M4 9l5 5',
  redo: 'M20 9H10a6 6 0 0 0 0 12h6M20 9l-5-5M20 9l-5 5',
  save: 'M5 4h12l3 3v13H5zM8 4v6h8V4M8 20v-6h8v6',
  open: 'M3 6h6l2 3h10v10H3z',
  newDoc: 'M6 3h9l4 4v14H6zM15 3v4h4',
  options: 'M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1',
  rebuild: 'M7 4h10v5H7zM9 9v11M15 9v11M5 20h14',
  suppress: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M6.5 6.5l11 11',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  folder: 'M3 6h6l2 3h10v10H3z',
  config: 'M5 4h6v6H5zM13 14h6v6h-6zM8 10v7h5',
  tree: 'M5 4v16M5 8h6M5 14h6M11 6h8v4h-8zM11 12h8v4h-8z',
  pm: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  rollback: 'M4 12h16M12 6v12',
  fix: 'M12 3v10M7 8h10M5 14a7 7 0 0 0 14 0',
  material: 'M4 6h16v12H4zM4 10c4-2 6 2 10 0s4-1 6 0M4 14c4-2 6 2 10 0s4-1 6 0',
  warn: 'M12 3l10 18H2zM12 10v5M12 18h.01',
};

const ACCENT: Record<string, string> = {
  extrude: '#d9a441', cut: '#d9a441', revolve: '#d9a441', sweep: '#d9a441', loft: '#d9a441', shell: '#d9a441', fillet: '#d9a441', chamfer: '#d9a441',
  thin: '#d9a441', part: '#d9a441', assembly: '#d9a441', insert: '#d9a441', hole: '#d9a441', import: '#d9a441', editPart: '#d9a441',
  check: '#1a9a3c', x: '#d02c2c', warn: '#d02c2c', plane: '#7a8fd6',
};

export function Icon({ name, size = 22 }: { name: string; size?: number }) {
  const d = P[name] ?? P.part;
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill={ACCENT[name] && !['check', 'x', 'warn'].includes(name) ? `${ACCENT[name]}55` : 'none'} stroke={['check', 'x', 'warn'].includes(name) ? ACCENT[name] : 'currentColor'} strokeWidth={['check', 'x'].includes(name) ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

export const hasIcon = (name: string) => name in P;
