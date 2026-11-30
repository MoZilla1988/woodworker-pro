import { useState, type DragEvent } from 'react';
import { MATE_ICONS, MATE_KIND_LABELS, allParts, canNest, isFixed, mateLabel, matesOfPart } from '../lib/assembly';
import type { Assembly, Mate } from '../lib/model';
import { findPlane } from '../lib/planes';
import type { MateFocus } from './AssemblyPanel';
import { faceLabel } from '../lib/faces';
import { featureTree, findHost, planeTree, type FeatureNode, type PartNode } from '../lib/features';
import type { Project } from '../lib/model';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { isSaved } from './sketchActions';
import type { SketchState } from './Viewport';

interface Props {
  project: Project;
  selectedId: string | null;
  sketch: SketchState | null;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  onEditSketch: (boardId: string, sketchId: string) => void;
  /** Select a part, a wall or an assembly by id. */
  onSelect: (id: string) => void;
  /** Light a mate up in the view while the pointer is over it. */
  onFocusMate: (f: MateFocus) => void;
  /** Keep a mate lit up after it is clicked, like clicking a mate in SolidWorks. */
  onPinMate: (f: MateFocus) => void;
}

const ICONS: Record<FeatureNode['kind'], string> = { stock: '▭', made: '⬆', sketch: '✎', cut: '◌', extrude: '⬆' };

/**
 * Walls, then each assembly with its parts and mates, then the loose parts.
 * Under every part: the board it starts from and each sketch with the cut or
 * extrude made from it, oldest first, like the feature tree in SolidWorks.
 * Click a sketch (or what was made from it) to edit the sketch.
 */
export function FeatureTree({ project, selectedId, sketch, unit, dispatch, onEditSketch, onSelect, onFocusMate, onPinMate }: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const format = (mm: number) => formatLength(mm, unit);
  const tree = featureTree(project, format);
  const assemblies = project.assemblies ?? [];
  const walls = project.walls ?? [];
  const byAssembly = new Map<string, PartNode[]>();
  const loose: PartNode[] = [];
  for (const part of tree) {
    const asm = project.boards.find((b) => b.id === part.boardId)?.assemblyId;
    if (asm && assemblies.some((a) => a.id === asm)) byAssembly.set(asm, [...(byAssembly.get(asm) ?? []), part]);
    else loose.push(part);
  }
  const sketchBoard = findHost(project, sketch?.boardId);
  const planes = planeTree(project, format);
  // Dragging a part or an assembly onto an assembly puts it inside; onto the project takes it out.
  const [dragging, setDragging] = useState<{ kind: 'part' | 'assembly'; id: string } | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const canDrop = (target: string | null) => {
    if (!dragging) return false;
    if (dragging.kind === 'part') return (project.boards.find((b) => b.id === dragging.id)?.assemblyId ?? null) !== target;
    const a = assemblies.find((x) => x.id === dragging.id);
    if (!a || (a.parentId ?? null) === target) return false;
    return target === null || canNest(project, dragging.id, target);
  };
  const dropProps = (target: string | null, key: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!canDrop(target)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropOn !== key) setDropOn(key);
    },
    onDragLeave: () => dropOn === key && setDropOn(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropOn(null);
      if (!dragging || !canDrop(target)) return;
      if (dragging.kind === 'part') dispatch({ type: 'setPartAssembly', boardId: dragging.id, assemblyId: target });
      else dispatch({ type: 'setAssemblyParent', id: dragging.id, parentId: target });
      setDragging(null);
    },
  });
  const dragProps = (kind: 'part' | 'assembly', id: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
      setDragging({ kind, id });
    },
    onDragEnd: () => {
      setDragging(null);
      setDropOn(null);
    },
  });
  const editingId = sketchBoard && sketch && isSaved(sketchBoard, sketch) ? sketch.sketchId : undefined;
  // A new sketch that is not kept yet still shows under its part while it is drawn.
  const drawing = sketchBoard && sketch?.face && !editingId ? { boardId: sketchBoard.id, name: sketch.name!, face: sketch.face, empty: !sketch.shape } : null;
  const toggle = (id: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const renderNode = (f: FeatureNode) => {
    const key = f.kind === 'sketch' ? f.sketchId : f.kind === 'cut' ? f.cutId : f.kind === 'extrude' ? f.group : `${f.kind}-${f.boardId}`;
    const target = f.kind === 'sketch' || f.kind === 'cut' || f.kind === 'extrude' ? { boardId: f.boardId, sketchId: f.sketchId } : f.kind === 'made' ? f.sketch : null;
    const editing = (f.kind === 'sketch' || f.kind === 'made') && !!target && target.sketchId === editingId;
    const title =
      f.kind === 'stock'
        ? 'The board this part starts from. Click to select it and change its size.'
        : f.kind === 'sketch'
          ? 'Click to open this sketch and change it'
          : f.kind === 'made' && !target
            ? 'The part it was extruded from was deleted, so its sketch cannot be edited'
            : 'Click to open the sketch this was made from';
    return (
      <li key={key} className={`tree-feature${editing ? ' editing' : ''}`}>
        <div className="tree-row">
          <button
            className="tree-label"
            title={title}
            onClick={() => (target ? onEditSketch(target.boardId, target.sketchId) : onSelect(f.boardId))}
          >
            <span className="tree-icon">{ICONS[f.kind]}</span> {f.label}
            {f.kind === 'sketch' && f.note && <span className="tree-note"> · {f.note}</span>}
            {target && <span className="tree-edit">✎</span>}
          </button>
          {f.kind === 'sketch' && (
            <button
              className="small danger tree-x"
              title={f.children.length ? 'Remove this sketch and what was made from it' : 'Remove this sketch'}
              onClick={() => dispatch({ type: 'deleteSketch', id: f.boardId, sketchId: f.sketchId })}
            >
              ✕
            </button>
          )}
          {f.kind === 'cut' && (
            <button
              className="small danger tree-x"
              title="Remove this cut (the sketch stays)"
              onClick={() => dispatch({ type: 'deleteCut', id: f.boardId, cutId: f.cutId })}
            >
              ✕
            </button>
          )}
        </div>
        {f.kind === 'sketch' && f.children.length > 0 && <ul>{f.children.map(renderNode)}</ul>}
      </li>
    );
  };

  /** One mate in a Mates list: point at it to light it up, click to keep it lit and open the assembly. */
  const mateRow = (assemblyId: string, m: Mate, key: string) => (
    <li key={key} className="tree-feature" onMouseEnter={() => onFocusMate({ assemblyId, mateId: m.id })} onMouseLeave={() => onFocusMate(null)}>
      <div className="tree-row">
        <button
          className="tree-label"
          title={`${MATE_KIND_LABELS[m.kind]} mate. Click to light it up and open the assembly to change it.`}
          onClick={() => {
            onSelect(assemblyId);
            onPinMate({ assemblyId, mateId: m.id });
          }}
        >
          <span className="tree-icon mate-icon">{MATE_ICONS[m.kind]}</span> {mateLabel(project, m, format)}
        </button>
        <button className="small danger tree-x" title="Remove this mate" onClick={() => dispatch({ type: 'deleteMate', assemblyId, mateId: m.id })}>
          ✕
        </button>
      </div>
    </li>
  );

  const renderPart = (part: PartNode) => {
    const isPlaneNode = !!findPlane(project, part.boardId);
    // Planes start folded when they hold nothing; parts start open.
    const open = isPlaneNode ? (part.features.length > 0 || drawing?.boardId === part.boardId) !== closed.has(part.boardId) : !closed.has(part.boardId);
    const board = project.boards.find((b) => b.id === part.boardId);
    const inAsm = !!board?.assemblyId && assemblies.some((a) => a.id === board.assemblyId);
    const partMates = inAsm ? matesOfPart(project, part.boardId) : [];
    const matesKey = `pm-${part.boardId}`;
    return (
      <li key={part.boardId}>
        <div className={`tree-part${part.boardId === selectedId && !sketch ? ' selected' : ''}`} {...(isPlaneNode ? {} : dragProps('part', part.boardId))}>
          <button className="twisty" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => toggle(part.boardId)}>
            {open ? '▾' : '▸'}
          </button>
          <button
            className="tree-label"
            onClick={() => onSelect(part.boardId)}
            title={
              isPlaneNode
                ? 'Click to select this plane, then click ✏ Sketch to draw on it'
                : inAsm
                  ? (isFixed(board) ? 'Fixed (f): mates move the other parts to this one. Select it to let it float.' : 'Floating (-): mates move this part. Select it to fix it in place.') +
                    ' Click to select this part. Drag it onto another assembly to move it there.'
                  : 'Select this part. Drag it onto an assembly to put it in.'
            }
          >
            {isPlaneNode ? '▱' : '🪵'} {inAsm && <span className="dof">{isFixed(board) ? '(f)' : '(-)'}</span>} {part.name}
          </button>
        </div>
        {open && (
          <ul>
            {part.features.map(renderNode)}
            {partMates.length > 0 && (
              <li>
                <div className="tree-part tree-mates-folder">
                  <button className="twisty" aria-label={closed.has(matesKey) ? 'Expand' : 'Collapse'} onClick={() => toggle(matesKey)}>
                    {closed.has(matesKey) ? '▸' : '▾'}
                  </button>
                  <span className="tree-label" title="The mates this part is in">
                    📂 Mates<span className="tree-note"> · {partMates.length}</span>
                  </span>
                </div>
                {!closed.has(matesKey) && <ul>{partMates.map(({ assemblyId, mate }) => mateRow(assemblyId, mate, `${part.boardId}-${mate.id}`))}</ul>}
              </li>
            )}
            {drawing?.boardId === part.boardId && (
              <li className="tree-feature editing" title="The sketch you are drawing now. It is kept once you cut, extrude or click Done.">
                <div className="tree-row">
                  <span className="tree-label">
                    <span className="tree-icon">✎</span> {drawing.name}
                    {isPlaneNode ? '' : ` (${faceLabel(drawing.face)})`}
                    <span className="tree-note"> · {drawing.empty ? 'drawing…' : 'not kept yet'}</span>
                  </span>
                </div>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  };

  const renderAssembly = (a: Assembly) => {
    const open = !closed.has(a.id);
    const parts = byAssembly.get(a.id) ?? [];
    const subs = assemblies.filter((x) => x.parentId === a.id);
    const count = allParts(project, a.id).length;
    const nested = !!a.parentId;
    return (
      <li key={a.id}>
        <div
          className={`tree-part tree-asm${a.id === selectedId && !sketch ? ' selected' : ''}${dropOn === a.id ? ' drop-target' : ''}`}
          {...dragProps('assembly', a.id)}
          {...dropProps(a.id, a.id)}
        >
          <button className="twisty" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => toggle(a.id)}>
            {open ? '▾' : '▸'}
          </button>
          <button
            className="tree-label"
            onClick={() => onSelect(a.id)}
            title={`Select this ${nested ? 'sub-assembly' : 'assembly'} to move it, add parts or mates. Drag it onto another assembly to make it a sub-assembly there; drag parts or assemblies onto it to put them in.`}
          >
            🧩 {nested && <span className="dof">{a.fixed ? '(f)' : '(-)'}</span>} {a.name}
            <span className="tree-note"> · {count} {count === 1 ? 'part' : 'parts'}</span>
          </button>
        </div>
        {open && (
          <ul>
            {subs.map(renderAssembly)}
            {parts.map(renderPart)}
            <li>
              <div className="tree-part tree-mates-folder">
                <button className="twisty" aria-label={closed.has(`mates-${a.id}`) ? 'Expand' : 'Collapse'} onClick={() => toggle(`mates-${a.id}`)}>
                  {closed.has(`mates-${a.id}`) ? '▸' : '▾'}
                </button>
                <button className="tree-label" title="All the mates that hold this assembly's parts together and to walls" onClick={() => onSelect(a.id)}>
                  📂 Mates<span className="tree-note"> · {a.mates.length}</span>
                </button>
              </div>
              {!closed.has(`mates-${a.id}`) && (
                <ul>
                  {a.mates.length === 0 && (
                    <li className="tree-feature">
                      <div className="tree-row">
                        <button className="tree-label tree-empty" title="Select the assembly, then click Add mate" onClick={() => onSelect(a.id)}>
                          No mates yet
                        </button>
                      </div>
                    </li>
                  )}
                  {a.mates.map((m) => mateRow(a.id, m, m.id))}
                </ul>
              )}
            </li>
          </ul>
        )}
      </li>
    );
  };

  return (
    <aside className="feature-tree" aria-label="Feature tree">
      <h2>Feature tree</h2>
      <div
        className={`tree-root${dropOn === '__root' ? ' drop-target' : ''}`}
        title="Project. Drop a part or an assembly here to take it out of its assembly."
        {...dropProps(null, '__root')}
      >
        📁 {project.name}
      </div>
      {tree.length === 0 && walls.length === 0 && <p className="hint">Add a board to start. Each part, sketch, extrude and cut shows up here.</p>}
      <ul className="tree">
        {planes.map(renderPart)}
        {walls.map((w) => (
          <li key={w.id}>
            <div className={`tree-part wall${w.id === selectedId && !sketch ? ' selected' : ''}`}>
              <span className="twisty" />
              <button className="tree-label" onClick={() => onSelect(w.id)} title="Select this wall to move or resize it">
                🧱 {w.name}
              </button>
            </div>
          </li>
        ))}
        {assemblies.filter((a) => !a.parentId || !assemblies.some((x) => x.id === a.parentId)).map(renderAssembly)}
        {loose.map(renderPart)}
      </ul>
      <p className="hint tree-foot">
        Click a plane, then <strong>✏ Sketch</strong>, to draw a new part in free space. Click a sketch to change it; the part made from it rebuilds. Drag parts and assemblies onto an
        assembly to put them in it; an assembly inside another moves as one unit.
      </p>
    </aside>
  );
}
