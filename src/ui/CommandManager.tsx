// The CommandManager: the tabbed toolbar across the top (Features, Sketch,
// Assembly, Drawing, Evaluate), laid out like SolidWorks.

import { saveBodies } from '../app/bodyActions';
import { exitSketch, sketchTool, startFeature } from '../app/actions';
import { startAppearance } from '../app/appearanceActions';
import { startMate } from '../app/assemblyActions';
import { startJoint } from '../app/joineryActions';
import { editSelectedComponent, newPartInAssembly, startExplode, startInterference, startMeasure, startMove } from '../app/commands';
import { addBom, autoBalloon, autoDimension, exportDxf, exportPdf, insertModelItems } from '../app/drawingActions';
import { convertEntities, mirrorSelected, startOffset, toggleConstruction, toggleDynamicMirror } from '../app/sketchActions';
import { activeDoc, getState, setState, useApp, workPart, type Command, type FeatureKind, type SketchTool } from '../app/store';
import { startPlaceView } from './DrawingPanels';
import { Icon } from './icons';
import { exportFlatDxf, isFlattened, toggleFlatten } from '../app/sheetActions';
import { weldGroups } from './WeldmentPM';
import { roomGroups } from './RoomPM';

interface Btn {
  icon: string;
  label: string;
  title: string;
  run: () => void;
  active?: boolean;
  big?: boolean;
}

type Group = Btn[];

const feat = (kind: FeatureKind) => () => startFeature(kind);
const tool = (t: SketchTool) => () => {
  sketchTool(t);
  // Tools with settings show them in the PropertyManager.
  if (getState().sketch && (t === 'polygon' || t === 'sketchFillet' || t === 'sketchChamfer')) setState({ leftTab: 'pm' });
};
const annotate = (kind: Extract<Command, { t: 'annotate' }>['kind']) => () => setState({ cmd: { t: 'annotate', kind }, leftTab: 'pm', sel: [] });

function featureGroups(): Group[] {
  const c = getState().cmd;
  const on = (type: string, op?: string) => c?.t === 'feature' && c.draft.type === type && (!op || (c.draft as { op?: string }).op === op);
  return [
    [
      { icon: 'extrude', label: 'Extruded Boss/Base', title: 'Extruded Boss/Base: pull a sketch out into a solid', run: feat('extrude'), big: true, active: on('extrude', 'boss') },
      { icon: 'revolve', label: 'Revolved Boss/Base', title: 'Revolved Boss/Base: spin a sketch around a centerline', run: feat('revolve'), big: true, active: on('revolve', 'boss') },
    ],
    [
      { icon: 'sweep', label: 'Swept Boss/Base', title: 'Swept Boss/Base: move a profile sketch along a path sketch', run: feat('sweep'), active: on('sweep', 'boss') },
      { icon: 'loft', label: 'Lofted Boss/Base', title: 'Lofted Boss/Base: blend between two or more profile sketches', run: feat('loft'), active: on('loft', 'boss') },
      { icon: 'thin', label: 'Thin Feature', title: 'Thin Feature: extrude just the outline with a wall thickness (sheet or tube)', run: feat('thin') },
    ],
    [
      { icon: 'cut', label: 'Extruded Cut', title: 'Extruded Cut: push a sketch into the solid to remove material', run: feat('cut'), big: true, active: on('extrude', 'cut') },
      { icon: 'hole', label: 'Hole Wizard', title: 'Hole Wizard: drill plain, counterbored or countersunk holes on a face', run: feat('hole'), big: true, active: on('hole') },
    ],
    [
      { icon: 'revolve', label: 'Revolved Cut', title: 'Revolved Cut: remove material by spinning a sketch', run: feat('revolveCut'), active: on('revolve', 'cut') },
      { icon: 'sweep', label: 'Swept Cut', title: 'Swept Cut: remove material along a path', run: feat('sweepCut'), active: on('sweep', 'cut') },
      { icon: 'loft', label: 'Lofted Cut', title: 'Lofted Cut: remove a blended shape', run: feat('loftCut'), active: on('loft', 'cut') },
    ],
    [
      { icon: 'fillet', label: 'Fillet', title: 'Fillet: round edges', run: feat('fillet'), big: true, active: on('fillet') },
      { icon: 'lpattern', label: 'Linear Pattern', title: 'Linear Pattern: repeat features in a row', run: feat('linearPattern'), big: true, active: on('linearPattern') },
    ],
    [
      { icon: 'chamfer', label: 'Chamfer', title: 'Chamfer: bevel edges', run: feat('chamfer'), active: on('chamfer') },
      { icon: 'cpattern', label: 'Circular Pattern', title: 'Circular Pattern: repeat features around an axis', run: feat('circularPattern'), active: on('circularPattern') },
      { icon: 'mirror', label: 'Mirror', title: 'Mirror: copy features to the other side of a plane', run: feat('mirror'), active: on('mirror') },
    ],
    [
      { icon: 'shell', label: 'Shell', title: 'Shell: hollow the part, leaving walls of a set thickness', run: feat('shell'), active: on('shell') },
      { icon: 'plane', label: 'Reference Geometry: Plane', title: 'Plane: a new plane at a distance from a plane or face, to sketch on', run: feat('plane'), active: on('plane') },
      { icon: 'coordSys', label: 'Coordinate System', title: 'Coordinate System: a reference origin and axes, for mass properties and measuring', run: feat('coordSys'), active: on('coordSys') },
    ],
    [{ icon: 'part', label: 'Save Bodies', title: 'Save Bodies: turn each solid body of this multibody part into its own part, put together in a new assembly', run: saveBodies, big: true },],
    [
      { icon: 'rib', label: 'Rib', title: 'Rib: a thin bracing wall grown from one sketched line until it meets the part', run: feat('rib'), active: on('rib') },
      { icon: 'draft', label: 'Draft', title: 'Draft: lean faces by an angle from a neutral plane (tapered legs, mould release)', run: feat('draft'), active: on('draft') },
      { icon: 'dome', label: 'Dome', title: 'Dome: a rounded cap on a round flat face (knobs, dowel ends)', run: feat('dome'), active: on('dome') },
    ],
  ];
}

function surfaceGroups(): Group[] {
  const c = getState().cmd;
  const on = (type: string) => c?.t === 'feature' && c.draft.type === type;
  return [
    [
      { icon: 'surfaceExtrude', label: 'Extruded Surface', title: 'Extruded Surface: pull a sketch (open or closed) into a sheet with no thickness', run: feat('surfaceExtrude'), big: true, active: on('surfaceExtrude') },
      { icon: 'surfaceRevolve', label: 'Revolved Surface', title: 'Revolved Surface: spin a sketch about a centerline into a surface', run: feat('surfaceRevolve'), big: true, active: on('surfaceRevolve') },
    ],
    [
      { icon: 'surfacePlanar', label: 'Planar Surface', title: 'Planar Surface: a flat surface filling a closed sketch', run: feat('surfacePlanar'), big: true, active: on('surfacePlanar') },
      { icon: 'surfaceOffset', label: 'Offset Surface', title: 'Offset Surface: copy faces a set distance away (0 copies them in place)', run: feat('surfaceOffset'), big: true, active: on('surfaceOffset') },
    ],
    [
      { icon: 'surfaceTrim', label: 'Trim Surface', title: 'Trim Surface: cut a surface with a sketch or a plane and keep one side', run: feat('surfaceTrim'), big: true, active: on('surfaceTrim') },
      { icon: 'surfaceKnit', label: 'Knit Surface', title: 'Knit Surface: join surfaces that touch into one; can make a solid when they close up', run: feat('surfaceKnit'), big: true, active: on('surfaceKnit') },
    ],
    [{ icon: 'thicken', label: 'Thicken', title: 'Thicken: give a surface a thickness, turning it into a solid', run: feat('thicken'), big: true, active: on('thicken') }],
  ];
}

function sheetGroups(): Group[] {
  const c = getState().cmd;
  const on = (type: string) => c?.t === 'feature' && c.draft.type === type;
  const flat = isFlattened(workPart());
  return [
    [
      { icon: 'baseFlange', label: 'Base Flange/Tab', title: 'Base Flange/Tab: make a sketch into sheet metal. A closed sketch gives a flat plate (or a tab on a face of the sheet); an open sketch of lines gives a bent channel', run: feat('baseFlange'), big: true, active: on('baseFlange') },
      { icon: 'sheetMetal', label: 'Sheet Metal', title: 'Sheet Metal parameters: thickness, bend radius, K-factor or bend allowance, relief and gauge table', run: feat('sheetMetal'), big: true, active: on('sheetMetal') },
    ],
    [
      { icon: 'convertSheet', label: 'Convert to Sheet Metal', title: 'Convert to Sheet Metal: turn a solid into sheet metal. Pick the fixed face and the edges to bend; the other corners are ripped open', run: feat('convertSheet'), big: true, active: on('convertSheet') },
      { icon: 'loftedBend', label: 'Lofted-Bend', title: 'Lofted Bend: join two open profile sketches on two planes with flat faces and bends (hoppers, transitions)', run: feat('loftedBend'), big: true, active: on('loftedBend') },
    ],
    [
      { icon: 'edgeFlange', label: 'Edge Flange', title: 'Edge Flange: bend a wall up from one or more edges of the sheet', run: feat('edgeFlange'), big: true, active: on('edgeFlange') },
      { icon: 'miterFlange', label: 'Miter Flange', title: 'Miter Flange: run a sketched profile along one or more edges, mitred at the corners', run: feat('miterFlange'), big: true, active: on('miterFlange') },
    ],
    [
      { icon: 'rip', label: 'Rip', title: 'Rip: open a gap along the corner edges of a shelled part, so Insert Bends can lay it flat', run: feat('rip'), active: on('rip') },
      { icon: 'flattenBends', label: 'Insert Bends', title: 'Insert Bends: turn a thin-walled (shelled) part into sheet metal, with a bend at every sharp corner', run: feat('insertBends'), active: on('flattenBends') },
    ],
    [
      { icon: 'hem', label: 'Hem', title: 'Hem: fold an edge back on itself (closed, open, tear drop or rolled)', run: feat('hem'), active: on('hem') },
      { icon: 'jog', label: 'Jog', title: 'Jog: two bends from one sketched line, stepping the sheet up or down', run: feat('jog'), active: on('jog') },
      { icon: 'sketchedBend', label: 'Sketched Bend', title: 'Sketched Bend: bend the sheet along a sketched line', run: feat('sketchedBend'), active: on('sketchedBend') },
    ],
    [
      { icon: 'unfold', label: 'Unfold', title: 'Unfold: lay chosen bends flat (to cut across them), then Fold them back', run: feat('unfold'), active: on('unfold') },
      { icon: 'fold', label: 'Fold', title: 'Fold: bend unfolded bends back', run: feat('fold'), active: on('fold') },
      { icon: 'flatPattern', label: flat ? 'Exit Flatten' : 'Flatten', title: 'Flatten: show the flat pattern (the blank cut from the sheet, with bend lines); click again to fold', run: toggleFlatten, active: flat },
    ],
    [
      { icon: 'cut', label: 'Extruded Cut', title: 'Extruded Cut: cut through the sheet (tick Link to thickness)', run: feat('cut'), active: on('extrude') },
      { icon: 'hole', label: 'Hole Wizard', title: 'Hole Wizard: holes through the sheet', run: feat('hole'), active: on('hole') },
      { icon: 'formTool', label: 'Forming Tool', title: 'Forming Tool: press a louver, lance, dimple, flange or rib into the sheet. Click a face to place each one', run: feat('formTool'), active: on('formTool') },
    ],
    [
      { icon: 'closedCorner', label: 'Closed Corner', title: 'Closed Corner: stretch flanges to close the gap where they meet (butt, overlap, underlap)', run: feat('closedCorner'), active: on('closedCorner') },
      { icon: 'breakCorner', label: 'Break-Corner/Corner-Trim', title: 'Break Corner: round or bevel the sharp corners of the sheet', run: feat('breakCorner'), active: on('breakCorner') },
    ],
    [{ icon: 'import', label: 'Export Flat DXF', title: 'Export to DXF/DWG: the flat pattern at full size, with bend lines, for a laser or punch', run: () => exportFlatDxf(), big: true }],
  ];
}

function sketchGroups(): Group[] {
  const s = getState();
  const cur = s.sketch?.tool;
  const t = (id: SketchTool, icon: string, label: string, title: string): Btn => ({ icon, label, title, run: tool(id), active: cur === id && !!s.sketch });
  return [
    [
      s.sketch
        ? { icon: 'exitSketch', label: 'Exit Sketch', title: 'Exit Sketch: close the sketch and keep it', run: () => exitSketch(true), big: true, active: true }
        : { icon: 'sketch', label: 'Sketch', title: 'Sketch: pick a plane or flat face and start drawing on it', run: tool('select'), big: true },
      t('dimension', 'dimension', 'Smart Dimension', 'Smart Dimension: click a line, a circle, or two things, then click to place the size and type a value'),
    ].map((b) => ({ ...b, big: true })),
    [t('line', 'line', 'Line', 'Line (L): click point to point; double-click or Esc to stop'), t('centerline', 'centerline', 'Centerline', 'Centerline: construction line for mirroring and revolving'), t('point', 'point', 'Point', 'Point')],
    [t('rect', 'rect', 'Corner Rectangle', 'Corner Rectangle: click two opposite corners'), t('centerRect', 'centerRect', 'Center Rectangle', 'Center Rectangle: click the middle, then a corner'), t('slot', 'slot', 'Straight Slot', 'Straight Slot: click the two ends, then the width')],
    [t('circle', 'circle', 'Circle', 'Circle: click the centre, then the edge'), t('ellipse', 'ellipse', 'Ellipse', 'Ellipse: click the centre, then the two radii'), t('spline', 'spline', 'Spline', 'Spline: click points for a smooth curve; double-click to finish')],
    [t('centerArc', 'centerArc', 'Centerpoint Arc', 'Centerpoint Arc: centre, start, end'), t('tangentArc', 'tangentArc', 'Tangent Arc', 'Tangent Arc: continue smoothly from the end of a line'), t('arc3', 'arc3', '3 Point Arc', '3 Point Arc: the two ends, then a point on the arc')],
    [
      t('sketchFillet', 'sketchFillet', 'Sketch Fillet', 'Sketch Fillet: click a corner to round it with a tangent arc; set the radius on the left'),
      t('sketchChamfer', 'sketchChamfer', 'Sketch Chamfer', 'Sketch Chamfer: click a corner to cut it off straight; set the distance on the left'),
      t('polygon', 'polygon', 'Polygon', 'Polygon: click the centre, then a corner; set the number of sides on the left'),
    ],
    [
      t('trim', 'trim', 'Trim Entities', 'Trim Entities: click the pieces to remove'),
      { icon: 'convert', label: 'Convert Entities', title: 'Convert Entities: copy the edges of the face you are sketching on into the sketch', run: () => void convertEntities() },
      { icon: 'offset', label: 'Offset Entities', title: 'Offset Entities: copy the selected outline a set distance away', run: startOffset },
    ],
    [
      { icon: 'mirror', label: 'Mirror Entities', title: 'Mirror Entities: copy the selection across a selected centerline', run: mirrorSelected },
      { icon: 'mirror', label: 'Dynamic Mirror', title: 'Dynamic Mirror: mirror everything you draw about the selected centerline', run: toggleDynamicMirror, active: !!s.sketch?.mirrorLine },
      { icon: 'construction', label: 'Construction Geometry', title: 'Construction Geometry: turn the selected lines into construction lines and back', run: toggleConstruction },
    ],
  ];
}

function assemblyGroups(): Group[] {
  const s = getState();
  const c = s.cmd;
  return [
    [
      { icon: 'insert', label: 'Insert Components', title: 'Insert Components: add parts or sub-assemblies to this assembly', run: () => setState({ cmd: { t: 'insert' }, leftTab: 'pm' }), big: true, active: c?.t === 'insert' },
      { icon: 'mate', label: 'Mate', title: 'Mate: position components by tying faces, edges and corners together', run: startMate, big: true, active: c?.t === 'mate' },
    ],
    [
      { icon: 'part', label: 'New Part', title: 'New Part: design a new part in place, using the other components as a guide', run: newPartInAssembly },
      { icon: 'editPart', label: s.context ? 'Finish Editing' : 'Edit Component', title: 'Edit Component: change the selected part without leaving the assembly', run: editSelectedComponent, active: !!s.context },
      { icon: 'library', label: 'Hardware Library', title: 'Hardware Library (Toolbox): screws, dowels, hinges and pulls', run: () => setState({ dialog: 'library' }) },
    ],
    [
      { icon: 'move', label: 'Move Component', title: 'Move Component: drag components; optional collision detection', run: () => startMove(false), active: c?.t === 'move' && !c.rotate },
      { icon: 'rotate', label: 'Rotate Component', title: 'Rotate Component: drag to turn a component', run: () => startMove(true), active: c?.t === 'move' && c.rotate },
    ],
    [
      { icon: 'explode', label: 'Exploded View', title: 'Exploded View: spread the components apart to show how it goes together', run: startExplode, big: true, active: c?.t === 'explode' },
      { icon: 'interference', label: 'Interference Detection', title: 'Interference Detection: find parts that run into each other', run: startInterference, big: true, active: c?.t === 'interference' },
    ],
    [
      { icon: 'joint', label: 'Joinery', title: 'Joinery: click two parts that touch and pick a joint (dado, mortise and tenon, dowels, biscuits, dovetail, box joint, half lap). The joint follows the parts when they change', run: () => startJoint('dado'), big: true, active: c?.t === 'joint' && c.kind !== 'cut' },
      { icon: 'cutWith', label: 'Cut With Part', title: 'Cut With Part: where one part runs into another, cut the second to fit the first (notches, housings, odd shapes)', run: () => startJoint('cut'), big: true, active: c?.t === 'joint' && c.kind === 'cut' },
    ],
  ];
}

function evaluateGroups(): Group[] {
  const s = getState();
  const doc = activeDoc();
  const g: Group[] = [
    [
      { icon: 'measure', label: 'Measure', title: 'Measure: sizes, distances and angles', run: startMeasure, big: true, active: s.cmd?.t === 'measure' },
      { icon: 'mass', label: 'Mass Properties', title: 'Mass Properties: mass, volume, surface area and centre of mass', run: () => setState({ dialog: 'mass' }), big: true },
    ],
    [{ icon: 'appearance', label: 'Edit Appearance', title: 'Edit Appearance: put oak, walnut, plywood, paint, brushed steel, chrome or drywall on faces, parts or the whole assembly', run: startAppearance, big: true, active: s.cmd?.t === 'appearance' }],
    [
      { icon: 'cutlist', label: 'Cut List', title: 'Cut List: every part with its finished size and material', run: () => setState({ dialog: 'cutList' }), big: true },
      { icon: 'nesting', label: 'Sheet Layout', title: 'Sheet Layout: nest the cut list on plywood sheets, with grain direction and saw kerf', run: () => setState({ dialog: 'nesting' }), big: true },
      { icon: 'section', label: 'Section View', title: 'Section View: cut the model in half on screen to see inside', run: () => setState({ section: !s.section }), big: true, active: s.section },
    ],
  ];
  if (doc?.kind === 'assembly') g.push([{ icon: 'interference', label: 'Interference Detection', title: 'Interference Detection', run: startInterference, big: true }]);
  if (doc?.kind === 'part') g.push([{ icon: 'equations', label: 'Equations', title: 'Equations: global variables and formulas that drive dimensions', run: () => setState({ dialog: 'equations' }), big: true }]);
  if (doc?.kind === 'part') g.push([{ icon: 'table', label: 'Design Table', title: 'Design Table: a table of sizes for each configuration of the part', run: () => setState({ dialog: 'designTable' }), big: true }]);
  return g;
}

function drawingGroups(): Group[] {
  const c = getState().cmd;
  const pv = (k: string) => c?.t === 'placeView' && c.kind === k;
  const an = (k: string) => c?.t === 'annotate' && c.kind === k;
  return [
    [
      { icon: 'view3', label: 'Standard 3 View', title: 'Standard 3 View: front, top and right views of a model', run: () => startPlaceView('standard3'), big: true, active: pv('standard3') },
      { icon: 'modelView', label: 'Model View', title: 'Model View: one view of a model in any orientation (isometric, front ...)', run: () => startPlaceView('model'), big: true, active: pv('model') },
    ],
    [
      { icon: 'projected', label: 'Projected View', title: 'Projected View: unfold a new view from the selected one', run: () => startPlaceView('projected'), active: pv('projected') },
      { icon: 'sectionView', label: 'Section View', title: 'Section View: cut through the selected view', run: () => startPlaceView('section'), active: pv('section') },
      { icon: 'detail', label: 'Detail View', title: 'Detail View: enlarge a circled area of the selected view', run: () => startPlaceView('detail'), active: pv('detail') },
    ],
    [
      { icon: 'dimension', label: 'Smart Dimension', title: 'Smart Dimension: add your own (reference) dimensions to a view', run: () => setState({ cmd: { t: 'drawDim', kind: 'smart', ref: false }, leftTab: 'pm', sel: [] }), big: true, active: c?.t === 'drawDim' && c.kind === 'smart' },
      { icon: 'modelItems', label: 'Model Items', title: 'Model Items: show the dimensions the part was built with', run: insertModelItems, big: true },
    ],
    [
      { icon: 'dimension', label: 'Autodimension', title: 'Autodimension: dimension the selected view (or all flat views) automatically', run: autoDimension },
      { icon: 'dimension', label: 'Ordinate Dimension', title: 'Ordinate Dimension: distances measured from one zero corner', run: () => setState({ cmd: { t: 'drawDim', kind: 'ordinate', ref: false }, leftTab: 'pm', sel: [] }), active: c?.t === 'drawDim' && c.kind === 'ordinate' },
      { icon: 'centermark', label: 'Center Mark', title: 'Center Mark: crosses on the holes of a view', run: annotate('centermark'), active: an('centermark') },
    ],
    [
      { icon: 'note', label: 'Note', title: 'Note: text on the sheet, with an optional leader arrow', run: annotate('note'), active: an('note') },
      { icon: 'balloon', label: 'Balloon', title: 'Balloon: label a part with its item number', run: annotate('balloon'), active: an('balloon') },
      { icon: 'autoBalloon', label: 'AutoBalloon', title: 'AutoBalloon: balloons for every part in the selected assembly view', run: autoBalloon },
    ],
    [
      { icon: 'table', label: 'Bill of Materials', title: 'Bill of Materials: a table of the parts in the assembly', run: () => addBom(false), big: true },
      { icon: 'cutlist', label: 'Cut List Table', title: 'Cut List Table: the parts with finished length, width, thickness and material', run: () => addBom(true), big: true },
    ],
    [
      { icon: 'balloon', label: 'Stacked Balloon', title: 'Stacked Balloon: several item numbers on one leader', run: annotate('stacked'), active: an('stacked') },
      { icon: 'centerline', label: 'Centerline', title: 'Centerline: a dash-dot line between two points', run: annotate('centerline'), active: an('centerline') },
      { icon: 'finish', label: 'Surface Finish', title: 'Surface Finish symbol', run: annotate('finish'), active: an('finish') },
    ],
    [
      { icon: 'datum', label: 'Datum Feature', title: 'Datum Feature symbol', run: annotate('datum'), active: an('datum') },
      { icon: 'gtol', label: 'Geometric Tolerance', title: 'Geometric Tolerance frame', run: annotate('gtol'), active: an('gtol') },
      { icon: 'weld', label: 'Weld Symbol', title: 'Weld / joint symbol with a leader', run: annotate('weld'), active: an('weld') },
    ],
    [
      { icon: 'pdf', label: 'Export PDF', title: 'Export PDF: every sheet of this drawing, ready to print', run: exportPdf, big: true },
      { icon: 'import', label: 'Export DXF', title: 'Export DXF: this sheet as a DXF file', run: exportDxf, big: true },
    ],
  ];
}

export function tabsFor(): string[] {
  const doc = activeDoc();
  if (!doc) return [];
  if (doc.kind === 'drawing') return ['Drawing', 'Evaluate'];
  if (doc.kind === 'assembly' && doc.room) return getState().context ? ['Room', 'Assembly', 'Features', 'Surfaces', 'Sheet Metal', 'Weldments', 'Sketch', 'Evaluate'] : ['Room', 'Assembly', 'Evaluate'];
  if (doc.kind === 'assembly') return getState().context ? ['Assembly', 'Features', 'Surfaces', 'Sheet Metal', 'Weldments', 'Sketch', 'Evaluate'] : ['Assembly', 'Evaluate'];
  return ['Features', 'Surfaces', 'Sheet Metal', 'Weldments', 'Sketch', 'Evaluate'];
}

export function CommandManager() {
  const tab = useApp((s) => s.tab);
  useApp((s) => s.cmd);
  useApp((s) => s.sketch);
  useApp((s) => s.active);
  useApp((s) => s.context);
  useApp((s) => s.section);
  useApp((s) => s.walk);
  useApp((s) => s.project);
  const tabs = tabsFor();
  const doc = activeDoc();
  const cur = tabs.includes(tab) ? tab : tabs[0];
  const part = workPart();
  let groups: Group[] = [];
  if (cur === 'Features' && part) groups = featureGroups();
  else if (cur === 'Sketch' && part) groups = sketchGroups();
  else if (cur === 'Sheet Metal' && part) groups = sheetGroups();
  else if (cur === 'Surfaces' && part) groups = surfaceGroups();
  else if (cur === 'Weldments' && part) groups = weldGroups();
  else if (cur === 'Room') groups = roomGroups();
  else if (cur === 'Assembly') groups = assemblyGroups();
  else if (cur === 'Drawing') groups = drawingGroups();
  else if (cur === 'Evaluate') groups = doc?.kind === 'drawing' ? [] : evaluateGroups();
  return (
    <div className="cm">
      <div className="cm-tools" role="toolbar" aria-label={cur}>
        {groups.map((g, i) => (
          <div key={i} className={`cm-group${g.every((b) => b.big) ? ' big' : ''}`}>
            {g.map((b) => (
              <button key={b.label} className={`cm-btn${b.big ? ' big' : ''}${b.active ? ' active' : ''}`} title={b.title} onClick={b.run}>
                <Icon name={b.icon} size={b.big ? 30 : 18} />
                <span>{b.label}</span>
              </button>
            ))}
          </div>
        ))}
        {!doc && <div className="cm-empty">Choose File &gt; New to start a part, an assembly or a drawing.</div>}
      </div>
      <div className="cm-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={t === cur} className={t === cur ? 'on' : ''} onClick={() => setState({ tab: t })}>
            {t}
          </button>
        ))}
      </div>
    </div>
  );
}
