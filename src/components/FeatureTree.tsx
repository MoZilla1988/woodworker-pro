import { useState } from 'react';
import { faceLabel } from '../lib/faces';
import { featureTree, type FeatureNode } from '../lib/features';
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
  onSelect: (boardId: string) => void;
}

const ICONS: Record<FeatureNode['kind'], string> = { stock: '▭', made: '⬆', sketch: '✎', cut: '◌', extrude: '⬆' };

/**
 * Every part, and under it the board it starts from and each sketch with the
 * cut or extrude made from it, oldest first, like the feature tree in
 * SolidWorks. Click a sketch (or what was made from it) to edit the sketch.
 */
export function FeatureTree({ project, selectedId, sketch, unit, dispatch, onEditSketch, onSelect }: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const tree = featureTree(project, (mm) => formatLength(mm, unit));
  const sketchBoard = sketch?.boardId ? project.boards.find((b) => b.id === sketch.boardId) : undefined;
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

  return (
    <aside className="feature-tree" aria-label="Feature tree">
      <h2>Feature tree</h2>
      <div className="tree-root" title="Project">
        📁 {project.name}
      </div>
      {tree.length === 0 && <p className="hint">Add a board to start. Each part, sketch, extrude and cut shows up here.</p>}
      <ul className="tree">
        {tree.map((part) => {
          const open = !closed.has(part.boardId);
          return (
            <li key={part.boardId}>
              <div className={`tree-part${part.boardId === selectedId && !sketch ? ' selected' : ''}`}>
                <button className="twisty" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => toggle(part.boardId)}>
                  {open ? '▾' : '▸'}
                </button>
                <button className="tree-label" onClick={() => onSelect(part.boardId)} title="Select this part">
                  🪵 {part.name}
                </button>
              </div>
              {open && (
                <ul>
                  {part.features.map(renderNode)}
                  {drawing?.boardId === part.boardId && (
                    <li className="tree-feature editing" title="The sketch you are drawing now. It is kept once you cut, extrude or click Done.">
                      <div className="tree-row">
                        <span className="tree-label">
                          <span className="tree-icon">✎</span> {drawing.name} ({faceLabel(drawing.face)})
                          <span className="tree-note"> · {drawing.empty ? 'drawing…' : 'not kept yet'}</span>
                        </span>
                      </div>
                    </li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <p className="hint tree-foot">Click a sketch to change it; the cut or part made from it rebuilds. Assemblies will show here too once they are added.</p>
    </aside>
  );
}
