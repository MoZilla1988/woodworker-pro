import { useState } from 'react';
import { featureTree, type FeatureNode } from '../lib/features';
import type { Project } from '../lib/model';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import type { SketchState } from './Viewport';

interface Props {
  project: Project;
  selectedId: string | null;
  sketch: SketchState | null;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  onEditCut: (boardId: string, cutId: string) => void;
  onEditExtrude: (boardId: string) => void;
  onSelect: (boardId: string) => void;
}

const ICONS: Record<FeatureNode['kind'], string> = { stock: '▭', extrude: '⬆', cut: '◌' };

/**
 * Every part, and under it how it was made and each cut, oldest first, like
 * the feature tree in SolidWorks. Click a feature to edit its sketch.
 */
export function FeatureTree({ project, selectedId, sketch, unit, dispatch, onEditCut, onEditExtrude, onSelect }: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const tree = featureTree(project, (mm) => formatLength(mm, unit));
  const edit = sketch?.edit;
  const isEditing = (f: FeatureNode) =>
    (f.kind === 'cut' && edit?.kind === 'cut' && edit.cut.id === f.cutId) ||
    (f.kind === 'extrude' && edit?.kind === 'extrude' && edit.group === f.group);
  const toggle = (id: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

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
                  {part.features.map((f) => {
                    const key = f.kind === 'cut' ? f.cutId : `${f.kind}-${f.boardId}`;
                    const editable = f.kind === 'cut' || (f.kind === 'extrude' && !f.parentMissing);
                    const title =
                      f.kind === 'stock'
                        ? 'The board this part starts from. Click to select it and change its size.'
                        : editable
                          ? 'Click to edit its sketch'
                          : 'The part it was extruded from was deleted, so its sketch cannot be edited';
                    return (
                      <li key={key} className={`tree-feature${isEditing(f) ? ' editing' : ''}`}>
                        <button
                          className="tree-label"
                          title={title}
                          onClick={() => {
                            if (f.kind === 'cut') onEditCut(f.boardId, f.cutId);
                            else if (f.kind === 'extrude' && !f.parentMissing) onEditExtrude(f.boardId);
                            else onSelect(f.boardId);
                          }}
                        >
                          <span className="tree-icon">{ICONS[f.kind]}</span> {f.label}
                          {editable && <span className="tree-edit">✎</span>}
                        </button>
                        {f.kind === 'cut' && (
                          <button
                            className="small danger tree-x"
                            title="Remove this cut"
                            onClick={() => dispatch({ type: 'deleteCut', id: f.boardId, cutId: f.cutId })}
                          >
                            ✕
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <p className="hint tree-foot">Click a cut or extrude to change its sketch. Assemblies will show here too once they are added.</p>
    </aside>
  );
}
