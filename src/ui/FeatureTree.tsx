// The FeatureManager design tree: every plane, sketch and feature of a part
// in the order it was made (with the rollback bar), the components and mates
// of an assembly, or the sheets and views of a drawing.

import { deleteOpening, deleteScene, editFloorPlan, editOpening, roomIn, showScene, startWalls, updateScene } from '../app/roomActions';
import { openingProblem, wallName } from '../lib/room';
import { addAppearancePick } from '../app/appearanceActions';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { deleteFeature, editFeature, editSketch, moveFeature, openDoc, ownerOfSketch, patchFeature, renameDoc, setRollback, toggleSuppress, viewBus } from '../app/actions';
import { deleteComponent, deleteMate, editMate, patchComponent, patchMate } from '../app/assemblyActions';
import { getBuilt, getBuiltBase } from '../app/built';
import { addJointPick, deleteJoint, editJoint, patchJoint } from '../app/joineryActions';
import { evalJoint } from '../lib/joinery';
import { deleteView } from '../app/drawingActions';
import { handlePick, treePick } from '../app/picking';
import { activeDoc, commitDoc, getState, select, setState, toast, useApp, workPart, type Sel } from '../app/store';
import { instanceLabels, mateLabel } from '../lib/assembly';
import { activeConfig, findDoc, sketchesOf, type AssemblyDoc, type Component, type DrawingDoc, type Feature, type Id, type PartDoc, type Project } from '../lib/doc';
import { sketchStatus } from '../view3d/SketchLayer';
import { Icon } from './icons';
import { isSurfaceFeature } from '../lib/more';
import { exportFlatDxf, toggleFlatten } from '../app/sheetActions';
import { isWeldment } from '../app/weldActions';
import { weldCutCount } from './WeldmentPM';

export const FEATURE_ICON = (f: Feature): string => {
  switch (f.type) {
    case 'sketch':
      return 'sketch';
    case 'extrude':
      return f.thin ? 'thin' : f.op === 'cut' ? 'cut' : 'extrude';
    case 'linearPattern':
      return 'lpattern';
    case 'baseFlange':
      return f.name.startsWith('Tab') ? 'tab' : 'baseFlange';
    case 'circularPattern':
      return 'cpattern';
    case 'roomWalls':
      return 'walls';
    default:
      return f.type;
  }
};

interface MenuItem {
  label: string;
  run: () => void;
  icon?: string;
  disabled?: boolean;
}

function ContextMenu({ at, items, close }: { at: { x: number; y: number }; items: MenuItem[]; close: () => void }) {
  useEffect(() => {
    const done = () => close();
    window.addEventListener('pointerdown', done);
    return () => window.removeEventListener('pointerdown', done);
  }, [close]);
  return (
    <div className="context-menu" style={{ left: at.x, top: Math.min(at.y, window.innerHeight - items.length * 28 - 12) }} onPointerDown={(e) => e.stopPropagation()}>
      {items.map((it) => (
        <button
          key={it.label}
          disabled={it.disabled}
          onClick={() => {
            close();
            it.run();
          }}
        >
          {it.icon && <Icon name={it.icon} size={16} />} {it.label}
        </button>
      ))}
    </div>
  );
}

function Rename({ value, done }: { value: string; done: (v: string | null) => void }) {
  const [text, setText] = useState(value);
  return (
    <input
      className="rename"
      autoFocus
      value={text}
      aria-label="Rename"
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(text);
        if (e.key === 'Escape') done(null);
      }}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

interface RowProps {
  icon: string;
  label: ReactNode;
  depth?: number;
  selected?: boolean;
  dim?: boolean;
  bad?: string;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onContext?: (e: React.MouseEvent) => void;
  expand?: boolean | null;
  onExpand?: () => void;
  drag?: { id: string; onDropAt: (dragged: string, below: boolean) => void };
  testId?: string;
}

function Row({ icon, label, depth = 0, selected, dim, bad, onClick, onDoubleClick, onContext, expand = null, onExpand, drag, testId }: RowProps) {
  const [over, setOver] = useState<'above' | 'below' | null>(null);
  return (
    <div
      className={`tree-row${selected ? ' sel' : ''}${dim ? ' dim' : ''}${bad ? ' bad' : ''}${over ? ` drop-${over}` : ''}`}
      style={{ paddingLeft: 6 + depth * 16 }}
      title={bad ?? (typeof label === 'string' ? label : undefined)}
      data-tree={testId}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => {
        if (!onContext) return;
        e.preventDefault();
        onContext(e);
      }}
      draggable={!!drag}
      onDragStart={(e) => drag && e.dataTransfer.setData('text/plain', drag.id)}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setOver(e.clientY > r.top + r.height / 2 ? 'below' : 'above');
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => {
        if (!drag) return;
        e.preventDefault();
        const id = e.dataTransfer.getData('text/plain');
        const below = over === 'below';
        setOver(null);
        if (id) drag.onDropAt(id, below);
      }}
    >
      <span
        className="twisty"
        onClick={(e) => {
          e.stopPropagation();
          onExpand?.();
        }}
      >
        {expand === null ? '' : expand ? '▾' : '▸'}
      </span>
      <Icon name={bad ? 'warn' : icon} size={17} />
      <span className="tree-label">{label}</span>
    </div>
  );
}

const STD = [
  ['front', 'Front Plane'],
  ['top', 'Top Plane'],
  ['right', 'Right Plane'],
] as const;

function PartTree({ part, project }: { part: PartDoc; project: Project }) {
  const sel = useApp((s) => s.sel);
  const sketch = useApp((s) => s.sketch);
  const context = useApp((s) => s.context);
  const [open, setOpen] = useState<Record<Id, boolean>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [renaming, setRenaming] = useState<Id | null>(null);
  const built = getBuilt(part);
  const cfg = activeConfig(part);
  const isSel = (id: Id) => sel.some((s) => s.k === 'feature' && s.id === id);
  const planeSel = (which: string) => sel.some((s) => s.k === 'geo' && s.ref.t === 'plane' && s.ref.plane.kind === 'std' && s.ref.plane.which === which);
  const rb = part.rollback ?? part.features.length;
  const nested = new Set(part.features.flatMap(sketchesOf));
  const idx = (id: Id) => part.features.findIndex((f) => f.id === id);
  /** Where a top-level row's group starts in the feature list (its nested sketches come first). */
  const groupStart = (f: Feature) => Math.min(idx(f.id), ...sketchesOf(f).map(idx).filter((i) => i >= 0));

  // Renaming the SolidWorks way: a slow double-click (click a name that is already selected), F2, or Rename in the right-click menu.
  const renameTimer = useRef<number | null>(null);
  const cancelSlowRename = () => {
    if (renameTimer.current !== null) window.clearTimeout(renameTimer.current);
    renameTimer.current = null;
  };
  /** Start renaming shortly after a click on an already selected name, unless a real double-click follows. */
  const slowRename = (key: Id) => {
    cancelSlowRename();
    renameTimer.current = window.setTimeout(() => {
      renameTimer.current = null;
      if (!getState().cmd && !getState().sketch) setRenaming(key);
    }, 450);
  };
  const renameFeature = (f: Feature, v: string | null) => {
    setRenaming(null);
    const name = v?.trim();
    if (!name || name === f.name) return;
    if (part.features.some((x) => x.name === name)) {
      toast(`Another feature is already called "${name}". Pick a different name.`);
      return;
    }
    patchFeature(f.id, { name });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F2' || getState().cmd || getState().sketch) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      const picked = getState().sel;
      const one = picked.length === 1 ? picked[0] : null;
      e.preventDefault();
      if (one?.k === 'feature') setRenaming(one.id);
      else if (one?.k === 'body') setRenaming(`body:${one.index}`);
      else if (!picked.length) setRenaming(part.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [part.id]);
  const bodyFeature = (b: { featureId?: Id }): Feature | undefined => part.features.find((x) => x.id === b.featureId);
  const click = (f: Feature, e: React.MouseEvent) => {
    if (getState().cmd && treePick(f.id)) return;
    if (getState().cmd) return;
    const plain = !(e.ctrlKey || e.metaKey || e.shiftKey);
    const wasOnly = plain && sel.length === 1 && isSel(f.id) && renaming !== f.id;
    select({ k: 'feature', id: f.id }, !plain);
    if (wasOnly && e.detail === 1) slowRename(f.id);
  };
  const context2 = (f: Feature, e: React.MouseEvent) => {
    if (getState().cmd || getState().sketch) return;
    select({ k: 'feature', id: f.id });
    const sup = cfg.suppressed[f.id] ?? !!f.suppressed;
    const sketchIds = sketchesOf(f);
    const items: MenuItem[] = [];
    if (f.type === 'sketch') items.push({ label: 'Edit Sketch', icon: 'sketch', run: () => editSketch(f.id) });
    else if (f.type !== 'import' && f.type !== 'weldment') {
      items.push({ label: 'Edit Feature', icon: FEATURE_ICON(f), run: () => editFeature(f.id) });
      if (sketchIds.length) items.push({ label: 'Edit Sketch', icon: 'sketch', run: () => editSketch(sketchIds[0]) });
    }
    if (f.type === 'flatPattern') {
      items.push({ label: sup ? 'Flatten' : 'Exit Flatten', icon: 'flatPattern', run: toggleFlatten });
      items.push({ label: 'Export to DXF/DWG', icon: 'import', run: () => exportFlatDxf() });
    }
    items.push({ label: sup ? 'Unsuppress' : 'Suppress', icon: 'suppress', run: () => toggleSuppress(f.id) });
    if (f.type === 'sketch' || f.type === 'plane' || isSurfaceFeature(f)) items.push({ label: f.hidden ? 'Show' : 'Hide', icon: 'eye', run: () => patchFeature(f.id, { hidden: !f.hidden }) });
    if (f.type === 'sketch') items.push({ label: 'Normal To', icon: 'plane', run: () => viewBus.emit({ t: 'normalTo', plane: f.plane }) });
    items.push({ label: 'Rollback', icon: 'rollback', run: () => setRollback(idx(f.id)) });
    if (part.rollback !== undefined) items.push({ label: 'Roll to End', icon: 'rollback', run: () => setRollback(undefined) });
    items.push({ label: 'Rename', run: () => setRenaming(f.id) });
    items.push({ label: 'Delete', icon: 'trash', run: () => deleteFeature(f.id) });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const featureRow = (f: Feature, depth: number, top: boolean) => {
    const i = idx(f.id);
    const sup = cfg.suppressed[f.id] ?? !!f.suppressed;
    const kids = sketchesOf(f)
      .map((id) => part.features.find((x) => x.id === id))
      .filter((x): x is Feature => !!x);
    const st = f.type === 'sketch' && !sup ? sketchStatus(f).status : null;
    const prefix = st === 'under' ? '(-) ' : st === 'over' ? '(+) ' : '';
    const editing = sketch?.sketchId === f.id;
    return (
      <div key={f.id + depth}>
        <Row
          icon={FEATURE_ICON(f)}
          depth={depth}
          testId={f.name}
          selected={isSel(f.id) || editing}
          dim={sup || i >= rb || !!f.hidden}
          bad={built?.errors[f.id]}
          expand={kids.length ? !!open[f.id] : null}
          onExpand={() => setOpen({ ...open, [f.id]: !open[f.id] })}
          onClick={(e) => click(f, e)}
          onDoubleClick={() => (cancelSlowRename(), !getState().cmd && !getState().sketch && editFeature(f.id))}
          onContext={(e) => context2(f, e)}
          drag={
            top
              ? {
                  id: f.id,
                  onDropAt: (dragged, below) => {
                    if (dragged === 'rollback') setRollback(below ? i + 1 : groupStart(f));
                    else if (dragged !== f.id) moveFeature(dragged, below ? i + 1 : groupStart(f));
                  },
                }
              : undefined
          }
          label={renaming === f.id ? <Rename value={f.name} done={(v) => renameFeature(f, v)} /> : `${prefix}${f.name}${f.type === 'joint' ? ' ->' : ''}${sup ? ' (suppressed)' : ''}`}
        />
        {open[f.id] && kids.map((k) => featureRow(k, depth + 1, false))}
      </div>
    );
  };

  const top = part.features.filter((f) => !(f.type === 'sketch' && nested.has(f.id)));
  const lastBuilt = top.filter((f) => idx(f.id) < rb).length;
  const bar = (
    <div className="rollback-bar" key="rollback" draggable title="Rollback bar: drag it up to go back in time, drag it down to return" onDragStart={(e) => e.dataTransfer.setData('text/plain', 'rollback')} onDoubleClick={() => setRollback(undefined)} />
  );
  const rows: ReactNode[] = [];
  top.forEach((f, n) => {
    if (n === lastBuilt) rows.push(bar);
    rows.push(featureRow(f, 1, true));
  });
  if (lastBuilt >= top.length) rows.push(bar);

  return (
    <div className="tree" onClick={() => !getState().cmd && !getState().sketch && select(null)}>
      {context && (
        <div className="tree-context">
          Editing {part.name} inside the assembly
          <button onClick={() => setState({ context: null, sel: [], cmd: null, tab: 'Assembly' })}>Done</button>
        </div>
      )}
      <Row
        icon="part"
        testId="root"
        label={`${part.name} (${cfg.name})`}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={() => setRenaming(part.id)}
        onContext={(e) => !getState().cmd && !getState().sketch && setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Rename', run: () => setRenaming(part.id) }] })}
      />
      {renaming === part.id && <Rename value={part.name} done={(v) => (setRenaming(null), v && renameDoc(part.id, v))} />}
      <div className="tree-row" style={{ paddingLeft: 22 }} onClick={(e) => e.stopPropagation()}>
        <span className="twisty" />
        <Icon name="material" size={17} />
        <select
          className="material"
          aria-label="Material"
          value={part.material}
          title="Material: what this part is cut from (shows in the cut list)"
          onChange={(e) => commitDoc({ ...part, material: e.target.value })}
        >
          {project.materials.map((m) => (
            <option key={m.name}>{m.name}</option>
          ))}
        </select>
      </div>
      {!isWeldment(part) && !!built?.bodies?.length && (
        <>
          <Row
            icon="folder"
            depth={1}
            testId="Solid Bodies"
            label={`Solid Bodies(${built.bodies.length})`}
            expand={!!open.bodies}
            onExpand={() => setOpen({ ...open, bodies: !open.bodies })}
            onClick={(e) => (e.stopPropagation(), setOpen({ ...open, bodies: !open.bodies }))}
          />
          {open.bodies &&
            built.bodies.map((b, i) => (
              // Pointing at a body lights the board up in the 3D view; clicking keeps it lit.
              <div key={i} onMouseEnter={() => setState({ bodyHover: i })} onMouseLeave={() => getState().bodyHover === i && setState({ bodyHover: null })}>
                <Row
                  icon="part"
                  depth={2}
                  testId={`body:${i}`}
                  // A body carries the name of the feature that made it, so renaming the body renames that feature.
                  label={renaming === `body:${i}` && bodyFeature(b) ? <Rename value={bodyFeature(b)!.name} done={(v) => renameFeature(bodyFeature(b)!, v)} /> : (b.name ?? `Body${i + 1}`)}
                  selected={sel.some((x) => x.k === 'body' && x.index === i)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (getState().cmd || getState().sketch) return;
                    const plain = !(e.shiftKey || e.metaKey || e.ctrlKey);
                    const wasOnly = plain && sel.length === 1 && sel[0].k === 'body' && sel[0].index === i && renaming !== `body:${i}`;
                    select({ k: 'body', index: i }, !plain);
                    if (wasOnly && e.detail === 1) slowRename(`body:${i}`);
                  }}
                  onDoubleClick={cancelSlowRename}
                  onContext={(e) => {
                    if (getState().cmd || getState().sketch || !bodyFeature(b)) return;
                    select({ k: 'body', index: i });
                    setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Rename', run: () => setRenaming(`body:${i}`) }] });
                  }}
                />
              </div>
            ))}
        </>
      )}
      {isWeldment(part) && <Row icon="cutlist" depth={1} testId="Cut list" label={`Cut list(${weldCutCount(part)})`} onDoubleClick={() => setState({ dialog: 'weldCutList' })} onClick={(e) => (e.stopPropagation(), !getState().cmd && !getState().sketch && setState({ dialog: 'weldCutList' }))} />}
      {STD.map(([which, name]) => (
        <Row
          key={which}
          icon="plane"
          depth={1}
          testId={name}
          label={name}
          selected={planeSel(which)}
          onClick={(e) => {
            e.stopPropagation();
            handlePick({ k: 'geo', path: getState().context?.path ?? [], ref: { t: 'plane', plane: { kind: 'std', which } } }, e.ctrlKey || e.metaKey);
          }}
        />
      ))}
      {(part.globals?.length || part.equations?.length) ? <Row icon="equations" depth={1} testId="Equations" label="Equations" onDoubleClick={() => setState({ dialog: 'equations' })} onClick={(e) => e.stopPropagation()} /> : null}
      <Row icon="origin" depth={1} label="Origin" onClick={(e) => e.stopPropagation()} />
      <div onClick={(e) => e.stopPropagation()}>{rows}</div>
      {menu && <ContextMenu at={menu} items={menu.items} close={() => setMenu(null)} />}
    </div>
  );
}

function AssemblyTree({ asm, project }: { asm: AssemblyDoc; project: Project }) {
  const sel = useApp((s) => s.sel);
  const status = useApp((s) => s.mateStatus)[asm.id] ?? {};
  const [open, setOpen] = useState<Record<Id, boolean>>({ mates: true });
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const labels = instanceLabels(project, asm);
  const cmd = useApp((s) => s.cmd);
  const room = asm.room ? roomIn(project, asm.id) : null;
  const compSel = (id: Id) => sel.some((s) => (s.k === 'comp' || s.k === 'geo') && s.path[0] === id);

  const compMenu = (c: Component, e: React.MouseEvent) => {
    if (getState().cmd) return;
    select({ k: 'comp', path: [c.id] });
    const doc = findDoc(project, c.ref);
    const items: MenuItem[] = [];
    if (asm.room?.walls === c.id) items.push({ label: 'Edit Floor Plan', icon: 'floorPlan', run: editFloorPlan }, { label: 'Walls…', icon: 'walls', run: startWalls });
    if (doc?.kind === 'part') items.push({ label: 'Edit Part', icon: 'editPart', run: () => setState({ context: { asmId: asm.id, path: [c.id], partId: doc.id }, tab: 'Features', sel: [] }) });
    items.push({ label: doc?.kind === 'assembly' ? 'Open Assembly' : 'Open Part', icon: 'open', run: () => openDoc(c.ref) });
    items.push({ label: c.fixed ? 'Float' : 'Fix', icon: 'fix', run: () => patchComponent(c.id, { fixed: !c.fixed }) });
    items.push({ label: c.hidden ? 'Show Components' : 'Hide Components', icon: 'eye', run: () => patchComponent(c.id, { hidden: !c.hidden }) });
    items.push({ label: c.suppressed ? 'Unsuppress' : 'Suppress', icon: 'suppress', run: () => patchComponent(c.id, { suppressed: !c.suppressed }) });
    if (doc?.kind === 'part' && doc.configs.length > 1)
      for (const cf of doc.configs) items.push({ label: `Configuration: ${cf.name}${(c.config ?? doc.activeConfig) === cf.id ? ' ✓' : ''}`, icon: 'config', run: () => patchComponent(c.id, { config: cf.id }) });
    items.push({ label: 'Delete', icon: 'trash', run: () => deleteComponent(c.id) });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const compRows = (a: AssemblyDoc, depth: number, lab: Map<Id, string>, topLevel: boolean): ReactNode =>
    a.components.map((c) => {
      const doc = findDoc(project, c.ref);
      const key = `${depth}:${c.id}`;
      const cfgName = doc?.kind === 'part' ? ` (${activeConfig(doc, c.config).name})` : '';
      return (
        <div key={key}>
          <Row
            icon={doc?.kind === 'assembly' ? 'assembly' : 'part'}
            depth={depth}
            testId={lab.get(c.id)}
            selected={topLevel && compSel(c.id)}
            dim={!!c.hidden || !!c.suppressed}
            expand={doc ? !!open[key] : null}
            onExpand={() => setOpen({ ...open, [key]: !open[key] })}
            onClick={(e) => {
              e.stopPropagation();
              if (topLevel && !getState().cmd) select({ k: 'comp', path: [c.id] }, e.ctrlKey || e.metaKey || e.shiftKey);
              else if (topLevel && getState().cmd?.t === 'explode') select({ k: 'comp', path: [c.id] }, true);
              else if (topLevel && getState().cmd?.t === 'joint') addJointPick([c.id]);
              else if (topLevel && getState().cmd?.t === 'appearance') addAppearancePick({ k: 'comp', path: [c.id] });
            }}
            onDoubleClick={() => !getState().cmd && openDoc(c.ref)}
            onContext={topLevel ? (e) => compMenu(c, e) : undefined}
            label={`${c.fixed ? '(f)' : '(-)'} ${lab.get(c.id) ?? '?'}${cfgName}${c.suppressed ? ' (suppressed)' : ''}`}
          />
          {open[key] && doc?.kind === 'part' && doc.features.filter((f) => f.type !== 'sketch').map((f) => <Row key={f.id} icon={FEATURE_ICON(f)} depth={depth + 1} dim label={f.name} />)}
          {open[key] && doc?.kind === 'assembly' && compRows(doc, depth + 1, instanceLabels(project, doc), false)}
        </div>
      );
    });

  return (
    <div className="tree" onClick={() => !getState().cmd && select(null)}>
      <Row icon="assembly" testId="root" label={renaming ? <Rename value={asm.name} done={(v) => (setRenaming(false), v && renameDoc(asm.id, v))} /> : `${asm.name} (Default)`} onDoubleClick={() => setRenaming(true)} onClick={(e) => e.stopPropagation()} onContext={(e) => !getState().cmd && setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Rename', run: () => setRenaming(true) }] })} />
      {STD.map(([which, name]) => (
        <Row key={which} icon="plane" depth={1} label={name} onClick={(e) => e.stopPropagation()} />
      ))}
      <Row icon="origin" depth={1} label="Origin" onClick={(e) => e.stopPropagation()} />
      {compRows(asm, 1, labels, true)}
      {room && (
        <>
          <Row icon="door" depth={1} label="Doors and Windows" expand={open.openings !== false} onExpand={() => setOpen({ ...open, openings: open.openings === false })} onClick={(e) => (e.stopPropagation(), setOpen({ ...open, openings: open.openings === false }))} />
          {open.openings !== false &&
            room.model.openings.map((o) => {
              const w = room.model.walls.find((x) => x.id === o.wall);
              return (
                <Row
                  key={o.id}
                  icon={o.kind}
                  depth={2}
                  testId={o.name}
                  selected={cmd?.t === 'opening' && cmd.id === o.id}
                  bad={openingProblem(o, room.model.walls, room.model.height) ?? undefined}
                  label={`${o.name} (${w ? wallName(w) : 'no wall'})`}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={() => !getState().cmd && editOpening(o.id)}
                  onContext={(e) => {
                    if (getState().cmd) return;
                    setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        { label: 'Edit Feature', icon: o.kind, run: () => editOpening(o.id) },
                        { label: 'Delete', icon: 'trash', run: () => deleteOpening(o.id) },
                      ],
                    });
                  }}
                />
              );
            })}
          <Row icon="scene" depth={1} label="Scenes" expand={open.scenes !== false} onExpand={() => setOpen({ ...open, scenes: open.scenes === false })} onClick={(e) => (e.stopPropagation(), setOpen({ ...open, scenes: open.scenes === false }))} />
          {open.scenes !== false &&
            room.info.scenes.map((sc) => (
              <Row
                key={sc.id}
                icon={sc.walk ? 'walk' : 'scene'}
                depth={2}
                testId={sc.name}
                label={sc.name}
                onClick={(e) => (e.stopPropagation(), !getState().cmd || getState().cmd?.t === 'scenes' ? showScene(sc.id) : undefined)}
                onContext={(e) =>
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: 'Show', icon: 'eye', run: () => showScene(sc.id) },
                      { label: 'Update to This View', icon: 'scene', run: () => updateScene(sc.id) },
                      { label: 'Delete', icon: 'trash', run: () => deleteScene(sc.id) },
                    ],
                  })
                }
              />
            ))}
        </>
      )}
      <Row icon="mate" depth={1} label="Mates" expand={!!open.mates} onExpand={() => setOpen({ ...open, mates: !open.mates })} onClick={(e) => (e.stopPropagation(), setOpen({ ...open, mates: !open.mates }))} />
      {open.mates &&
        asm.mates.map((m) => (
          <Row
            key={m.id}
            icon="mate"
            depth={2}
            testId={m.name}
            selected={sel.some((s) => s.k === 'mate' && s.id === m.id)}
            dim={!!m.suppressed}
            bad={status[m.id] === 'conflict' ? 'This mate cannot be satisfied together with the others (over defined).' : status[m.id] === 'missing' ? 'The face or edge this mate used is gone.' : undefined}
            label={mateLabel(project, asm, m)}
            onClick={(e) => {
              e.stopPropagation();
              if (!getState().cmd) select({ k: 'mate', id: m.id });
            }}
            onDoubleClick={() => !getState().cmd && editMate(m.id)}
            onContext={(e) => {
              if (getState().cmd) return;
              select({ k: 'mate', id: m.id });
              setMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { label: 'Edit Feature', icon: 'mate', run: () => editMate(m.id) },
                  { label: m.suppressed ? 'Unsuppress' : 'Suppress', icon: 'suppress', run: () => patchMate(m.id, { suppressed: !m.suppressed }) },
                  { label: 'Delete', icon: 'trash', run: () => deleteMate(m.id) },
                ],
              });
            }}
          />
        ))}
      {!!asm.joints?.length && <Row icon="joint" depth={1} label="Joints" expand={open.joints !== false} onExpand={() => setOpen({ ...open, joints: open.joints === false })} onClick={(e) => (e.stopPropagation(), setOpen({ ...open, joints: open.joints === false }))} />}
      {open.joints !== false &&
        asm.joints?.map((j) => (
          <Row
            key={j.id}
            icon="joint"
            depth={2}
            testId={j.name}
            selected={sel.some((s) => s.k === 'joint' && s.id === j.id)}
            dim={!!j.suppressed}
            bad={j.suppressed ? undefined : evalJoint(project, asm, j, getBuiltBase).error}
            label={`${j.name} (${labels.get(j.a[0]) ?? '?'}, ${labels.get(j.b[0]) ?? '?'})${j.suppressed ? ' (suppressed)' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!getState().cmd) select({ k: 'joint', id: j.id });
            }}
            onDoubleClick={() => !getState().cmd && editJoint(j.id)}
            onContext={(e) => {
              if (getState().cmd) return;
              select({ k: 'joint', id: j.id });
              setMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { label: 'Edit Feature', icon: 'joint', run: () => editJoint(j.id) },
                  { label: j.suppressed ? 'Unsuppress' : 'Suppress', icon: 'suppress', run: () => patchJoint(j.id, { suppressed: !j.suppressed }) },
                  { label: 'Delete', icon: 'trash', run: () => deleteJoint(j.id) },
                ],
              });
            }}
          />
        ))}
      {menu && <ContextMenu at={menu} items={menu.items} close={() => setMenu(null)} />}
    </div>
  );
}

function DrawingTree({ doc, project }: { doc: DrawingDoc; project: Project }) {
  const sel = useApp((s) => s.sel);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  return (
    <div className="tree" onClick={() => !getState().cmd && select(null)}>
      <Row icon="drawing" testId="root" label={doc.name} />
      {doc.sheets.map((sh) => (
        <div key={sh.id}>
          <Row
            icon="newDoc"
            depth={1}
            selected={doc.activeSheet === sh.id}
            label={`${sh.name} (${sh.size}, ${sh.scale >= 1 ? `${sh.scale}:1` : `1:${Math.round(1 / sh.scale)}`})`}
            onClick={(e) => (e.stopPropagation(), commitDoc({ ...doc, activeSheet: sh.id }))}
            onDoubleClick={() => setState({ dialog: 'sheet' })}
          />
          {sh.views.map((v) => (
            <Row
              key={v.id}
              icon={v.derived === 'section' ? 'sectionView' : v.derived === 'detail' ? 'detail' : v.derived === 'projected' ? 'projected' : 'modelView'}
              depth={2}
              testId={v.name}
              selected={sel.some((s) => s.k === 'view' && s.id === v.id)}
              label={`${v.name} (${findDoc(project, v.model)?.name ?? 'missing'})`}
              onClick={(e) => {
                e.stopPropagation();
                if (!getState().cmd) select({ k: 'view', id: v.id } as Sel);
              }}
              onContext={(e) => setMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Delete', icon: 'trash', run: () => deleteView(v.id) }] })}
            />
          ))}
          {sh.tables.map((t) => (
            <Row key={t.id} icon="table" depth={2} label={t.cutList ? 'Cut list' : 'Bill of Materials'} selected={sel.some((s) => s.k === 'table' && s.id === t.id)} onClick={(e) => (e.stopPropagation(), select({ k: 'table', id: t.id }))} />
          ))}
        </div>
      ))}
      {menu && <ContextMenu at={menu} items={menu.items} close={() => setMenu(null)} />}
    </div>
  );
}

export function FeatureTree() {
  const project = useApp((s) => s.project);
  useApp((s) => s.active);
  useApp((s) => s.context);
  useApp((s) => s.kernel);
  const doc = activeDoc();
  const part = workPart();
  if (!doc) return <div className="tree tree-empty">No document is open. Choose File &gt; New.</div>;
  if (part) return <PartTree part={part} project={project} />;
  if (doc.kind === 'assembly') return <AssemblyTree asm={doc} project={project} />;
  if (doc.kind === 'drawing') return <DrawingTree doc={doc} project={project} />;
  return null;
}

export { ownerOfSketch };
