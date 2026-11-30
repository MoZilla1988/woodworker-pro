import { useEffect, useRef, useState } from 'react';
import { CutList } from './components/CutList';
import { FeatureTree } from './components/FeatureTree';
import { Inspector } from './components/Inspector';
import { MeasurePanel, type MeasureState } from './components/MeasurePanel';
import { SketchPanel } from './components/SketchPanel';
import { Viewport, type SketchState } from './components/Viewport';
import { AssemblyPanel, MatePanel, type MateFocus, type MateState } from './components/AssemblyPanel';
import { RotatePanel } from './components/RotatePanel';
import { WallPanel } from './components/WallPanel';
import { PlanePanel, PlanePickPanel } from './components/PlanePanel';
import { freshSketch } from './components/sketchActions';
import { findAssembly, findWall, mateAssemblyFor } from './lib/assembly';
import { buildCutList, cutListCsv } from './lib/cutlist';
import { findHost, findSketch } from './lib/features';
import { isProject, newId, newProject, type Project, type SketchShape } from './lib/model';
import { findPlane, isStandardPlane } from './lib/planes';
import { exportAssembly } from './lib/subassembly';
import { useAppState } from './lib/store';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';

function download(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const toolFor = (s: SketchShape) => (s.kind === 'profile' ? 'lines' : s.kind) as SketchState['tool'];

const safeName = (name: string) => name.replace(/[^\w\- ]+/g, '').trim() || 'project';

export default function App() {
  const [state, dispatch] = useAppState();
  const { project, selectedId, unit } = state;
  const fileInput = useRef<HTMLInputElement>(null);
  // Inserting a saved assembly: the file box, and the assembly it goes into (null = top level).
  const insertInput = useRef<HTMLInputElement>(null);
  const insertInto = useRef<string | null>(null);
  const selectedPlane = findPlane(project, selectedId) ?? null;
  // Picking what a new plane is made from.
  const [planePick, setPlanePick] = useState(false);
  const selected = project.boards.find((b) => b.id === selectedId) ?? null;
  const selectedWall = selectedId ? findWall(project, selectedId) ?? null : null;
  const selectedAssembly = selectedId ? findAssembly(project, selectedId) ?? null : null;
  const [sketch, setSketch] = useState<SketchState | null>(null);
  // A mate being picked in the view, and the assembly that clicked parts join.
  const [addingTo, setAddingTo] = useState<string | null>(null);
  // A mate pointed at (hover) or clicked (stays lit) in the tree or panel.
  const [hoverMate, setHoverMate] = useState<MateFocus>(null);
  const [pinnedMate, setPinnedMate] = useState<MateFocus>(null);
  const [mate, setMate] = useState<MateState | null>(null);
  const focusMate = hoverMate ?? (mate?.last ? { assemblyId: mate.assemblyId, mateId: mate.last } : null) ?? pinnedMate;
  // The Rotate tool, and how far a ring drag jumps (degrees, null = free).
  const [rotating, setRotating] = useState(false);
  const [rotateSnap, setRotateSnap] = useState<number | null>(15);
  const startRotate = (id?: string) => {
    setSketch(null);
    setMeasure(null);
    setMate(null);
    setAddingTo(null);
    if (id) dispatch({ type: 'select', id });
    setRotating(true);
  };
  const startMate = (assemblyId: string) => {
    setSketch(null);
    setMeasure(null);
    setAddingTo(null);
    setRotating(false);
    setMate({ assemblyId, part: null, hover: null, error: null });
  };
  // The toolbar's Mate button: mate in the selected assembly, the selected
  // part's assembly, or the only one. With no assembly yet, make one (holding
  // the selected part, if any); loose parts join it as they are mated.
  const toggleMate = () => {
    if (mate) return setMate(null);
    setPlanePick(false);
    let id = mateAssemblyFor(project, selectedId);
    if (!id) {
      id = newId();
      dispatch({ type: 'createAssembly', boardIds: selected && !selected.assemblyId ? [selected.id] : [], id });
    } else dispatch({ type: 'select', id });
    startMate(id);
  };
  // Group the selected part (if any) into a new assembly and open it. With an
  // assembly selected, the new one is made around it, as its sub-assembly.
  const newAssembly = () => {
    setSketch(null);
    setMeasure(null);
    setMate(null);
    setPlanePick(false);
    dispatch({
      type: 'createAssembly',
      boardIds: selected && !selected.assemblyId ? [selected.id] : [],
      subIds: selectedAssembly ? [selectedAssembly.id] : [],
    });
    setAddingTo(null);
  };
  const sketchBoard = findHost(project, sketch?.boardId) ?? null;
  const startSketch = () => {
    setRotating(false);
    setMeasure(null);
    setMate(null);
    setAddingTo(null);
    setPlanePick(false);
    // With a plane selected, sketch straight on it, like SolidWorks.
    if (selectedPlane) setSketch(freshSketch(project, selectedPlane.id, selectedPlane.face, 'rect'));
    else setSketch({ boardId: null, face: null, tool: 'rect', shape: null });
  };
  const startPlane = () => {
    setRotating(false);
    setMeasure(null);
    setMate(null);
    setAddingTo(null);
    setSketch(null);
    setPlanePick(true);
  };
  /** Save an assembly on its own, to insert into other projects or assemblies. */
  const saveAssembly = (id: string) => {
    const saved = exportAssembly(project, id);
    if (saved) download(`${safeName(saved.name)}.wwp.json`, JSON.stringify(saved, null, 2), 'application/json');
  };
  /** Ask for a saved assembly (or project) file and insert it, inside `parentId` or at the top level. */
  const insertAssemblyFile = (parentId: string | null) => {
    insertInto.current = parentId;
    insertInput.current?.click();
  };
  const readProjectFile = async (file: File): Promise<Project | null> => {
    try {
      const data = JSON.parse(await file.text());
      if (!isProject(data)) throw new Error('not a project');
      return data;
    } catch {
      alert('That file is not a Woodworker Pro project or assembly.');
      return null;
    }
  };
  // The tape measure; null when it is not in use.
  const [measure, setMeasure] = useState<MeasureState | null>(null);
  const startMeasure = () => {
    setPlanePick(false);
    setRotating(false);
    setSketch(null);
    setMate(null);
    setAddingTo(null);
    setMeasure({ from: null, hover: null });
  };

  // Reopen a saved sketch for editing. Its cut or extruded parts rebuild on Update.
  const editSketch = (boardId: string, sketchId: string) => {
    const sk = findSketch(project, boardId, sketchId);
    if (!sk) return;
    setMeasure(null);
    dispatch({ type: 'select', id: boardId });
    setSketch({ boardId, face: sk.face, tool: sk.shape ? toolFor(sk.shape) : 'rect', shape: sk.shape, repeat: sk.repeat, sketchId: sk.id, name: sk.name });
  };
  const editCut = (boardId: string, cutId: string) => {
    const cut = project.boards.find((b) => b.id === boardId)?.cuts?.find((c) => c.id === cutId);
    if (cut?.sketchId) editSketch(boardId, cut.sketchId);
  };
  // Open the sketch an extruded part was made from, on the part it came out of.
  const editExtrude = (boardId: string) => {
    const src = project.boards.find((b) => b.id === boardId)?.source;
    if (src?.sketchId) editSketch(src.boardId, src.sketchId);
  };
  const selectPart = (id: string) => {
    setPinnedMate(null);
    setSketch(null);
    setPlanePick(false);
    setMate(null);
    if (addingTo && id !== addingTo) setAddingTo(null);
    dispatch({ type: 'select', id });
  };

  // Leave sketch mode if its board disappears (undo, delete, open).
  useEffect(() => {
    if (sketch?.boardId && !sketchBoard) setSketch(null);
  }, [sketch, sketchBoard]);
  // Leave mate or add-parts mode if the assembly disappears or another thing is selected.
  useEffect(() => {
    if (mate && (!findAssembly(project, mate.assemblyId) || selectedId !== mate.assemblyId)) setMate(null);
    if (addingTo && (!findAssembly(project, addingTo) || selectedId !== addingTo)) setAddingTo(null);
  }, [project, mate, addingTo, selectedId]);

  // Keyboard shortcuts: Cmd on Mac, Ctrl on Windows.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, select, textarea')) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if (mod && k === 'y') {
        e.preventDefault();
        dispatch({ type: 'redo' });
      } else if (mod && k === 'd' && selectedId) {
        e.preventDefault();
        dispatch({ type: 'duplicate', id: selectedId });
      } else if ((k === 'delete' || k === 'backspace') && selectedId && !sketch && !mate && !addingTo) {
        e.preventDefault();
        if (selectedPlane) {
          if (!isStandardPlane(selectedPlane)) dispatch({ type: 'deletePlane', id: selectedId });
        } else if (selectedWall) dispatch({ type: 'deleteWall', id: selectedId });
        else if (selectedAssembly) dispatch({ type: 'deleteAssembly', id: selectedId, keepParts: false });
        else dispatch({ type: 'delete', id: selectedId });
      } else if (k === 'escape') {
        if (planePick) setPlanePick(false);
        else if (rotating) setRotating(false);
        else if (mate?.part) setMate({ ...mate, part: null, error: null });
        else if (mate) setMate(null);
        else if (addingTo) setAddingTo(null);
        else if (measure?.from) setMeasure({ ...measure, from: null });
        else if (measure) setMeasure(null);
        else if (sketch) setSketch(null);
        else dispatch({ type: 'select', id: null });
      } else if (k === 's' && !mod && !sketch) {
        startSketch();
      } else if (k === 'm' && !mod) {
        if (measure) setMeasure(null);
        else startMeasure();
      } else if (k === 'r' && !mod && !sketch) {
        if (rotating) setRotating(false);
        else startRotate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dispatch, selectedId, sketch, measure, mate, addingTo, selectedWall, selectedAssembly, selectedPlane, rotating, planePick, project]);

  const openFile = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      if (!isProject(data)) throw new Error('not a project');
      dispatch({ type: 'load', project: data });
    } catch {
      alert('That file is not a Woodworker Pro project.');
    }
  };

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">Woodworker Pro</div>
        <input
          className="project-name"
          key={project.name}
          defaultValue={project.name}
          aria-label="Project name"
          onBlur={(e) => e.target.value.trim() && e.target.value !== project.name && dispatch({ type: 'rename', name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <button className="primary" onClick={() => dispatch({ type: 'add' })}>
          + Add board
        </button>
        <button className={sketch ? 'active' : ''} onClick={() => (sketch ? setSketch(null) : startSketch())} title="Sketch on a plane or a face, then extrude it into a part (S)">
          ✏ Sketch
        </button>
        <button className={planePick ? 'active' : ''} onClick={() => (planePick ? setPlanePick(false) : startPlane())} title="Make a plane to sketch on: offset from another plane, or on a face of a part">
          ▱ Plane
        </button>
        <button className={measure ? 'active' : ''} onClick={() => (measure ? setMeasure(null) : startMeasure())} title="Measure between two points (M)">
          📏 Measure
        </button>
        <button className={rotating ? 'active' : ''} onClick={() => (rotating ? setRotating(false) : startRotate())} title="Rotate a part or a whole assembly to any angle (R)">
          🔄 Rotate
        </button>
        <button
          className={mate ? 'active' : ''}
          onClick={toggleMate}
          title="Mate parts: click a face, edge or corner on one part, then the one to hold it against. Loose parts join the assembly."
        >
          🔗 Mate
        </button>
        <button onClick={newAssembly} title="Group parts into an assembly that moves as one and can be mated to a wall">
          🧩 New assembly
        </button>
        <button
          onClick={() => insertAssemblyFile(selectedAssembly?.id ?? null)}
          title={selectedAssembly ? `Insert a saved assembly into ${selectedAssembly.name} as a sub-assembly` : 'Insert a saved assembly (or project) into this one; it moves as one unit'}
        >
          📥 Insert assembly
        </button>
        <button onClick={() => dispatch({ type: 'addWall' })} title="Stand a wall behind the model to attach parts and assemblies to">
          🧱 Add wall
        </button>
        <button onClick={() => dispatch({ type: 'undo' })} disabled={!state.past.length} title={`Undo (${MOD}Z)`}>
          Undo
        </button>
        <button onClick={() => dispatch({ type: 'redo' })} disabled={!state.future.length} title={`Redo (${MOD}Shift+Z)`}>
          Redo
        </button>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="Units">
          <button className={unit === 'in' ? 'active' : ''} onClick={() => dispatch({ type: 'unit', unit: 'in' })}>
            Inches
          </button>
          <button className={unit === 'mm' ? 'active' : ''} onClick={() => dispatch({ type: 'unit', unit: 'mm' })}>
            mm
          </button>
        </div>
        <button
          onClick={() => {
            if (project.boards.length === 0 || confirm('Start a new project? Save this one first if you want to keep it.')) {
              dispatch({ type: 'load', project: newProject() });
            }
          }}
        >
          New
        </button>
        <button onClick={() => fileInput.current?.click()}>Open…</button>
        <button onClick={() => download(`${safeName(project.name)}.wwp.json`, JSON.stringify(project, null, 2), 'application/json')}>
          Save
        </button>
        <button
          disabled={!project.boards.length}
          onClick={() => download(`${safeName(project.name)} cut list.csv`, cutListCsv(buildCutList(project), unit), 'text/csv')}
        >
          Export CSV
        </button>
        <input
          ref={insertInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            const source = f ? await readProjectFile(f) : null;
            if (source) dispatch({ type: 'insertAssembly', source, parentId: insertInto.current });
          }}
        />
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) openFile(f);
            e.target.value = '';
          }}
        />
      </header>
      <main className="workspace">
        <FeatureTree
          project={project}
          selectedId={selectedId}
          sketch={sketch}
          unit={unit}
          dispatch={dispatch}
          onEditSketch={editSketch}
          onSelect={selectPart}
          onFocusMate={setHoverMate}
          onPinMate={setPinnedMate}
        />
        <Viewport
          project={project}
          selectedId={selectedId}
          unit={unit}
          sketch={sketch}
          setSketch={setSketch}
          measure={measure}
          setMeasure={setMeasure}
          mate={mate}
          setMate={setMate}
          addingTo={addingTo}
          rotating={rotating}
          rotateSnap={rotateSnap}
          focusMate={focusMate}
          planePick={planePick}
          onPickPlane={(ref) => {
            setPlanePick(false);
            dispatch({ type: 'addPlane', ref });
          }}
          dispatch={dispatch}
        />
        {planePick ? (
          <PlanePickPanel unit={unit} onCancel={() => setPlanePick(false)} />
        ) : measure ? (
          <MeasurePanel project={project} measure={measure} unit={unit} dispatch={dispatch} onDone={() => setMeasure(null)} />
        ) : mate ? (
          <MatePanel project={project} mate={mate} unit={unit} dispatch={dispatch} setMate={setMate} onDone={() => setMate(null)} />
        ) : rotating && !selectedWall ? (
          <RotatePanel
            project={project}
            targetId={selected?.id ?? selectedAssembly?.id ?? null}
            snap={rotateSnap}
            setSnap={setRotateSnap}
            dispatch={dispatch}
            onSelect={selectPart}
            onDone={() => setRotating(false)}
          />
        ) : selectedAssembly ? (
          <AssemblyPanel
            project={project}
            assembly={selectedAssembly}
            unit={unit}
            addingParts={addingTo === selectedAssembly.id}
            dispatch={dispatch}
            onAddParts={(on) => setAddingTo(on ? selectedAssembly.id : null)}
            onAddMate={() => startMate(selectedAssembly.id)}
            onSelect={selectPart}
            onFocusMate={setHoverMate}
            onRotate={() => startRotate(selectedAssembly.id)}
            onSave={() => saveAssembly(selectedAssembly.id)}
            onInsert={() => insertAssemblyFile(selectedAssembly.id)}
          />
        ) : selectedPlane && !sketch ? (
          <PlanePanel project={project} plane={selectedPlane} unit={unit} dispatch={dispatch} onSketch={startSketch} onEditSketch={editSketch} />
        ) : selectedWall ? (
          <WallPanel wall={selectedWall} unit={unit} dispatch={dispatch} />
        ) : sketch ? (
          <SketchPanel
            board={sketchBoard}
            project={project}
            sketch={sketch}
            unit={unit}
            setSketch={setSketch}
            dispatch={dispatch}
          />
        ) : (
          <Inspector
            project={project}
            board={selected}
            unit={unit}
            dispatch={dispatch}
            onSketch={startSketch}
            onEditCut={editCut}
            onEditExtrude={editExtrude}
            onRotate={() => selected && startRotate(selected.id)}
            onSelect={selectPart}
          />
        )}
      </main>
      <CutList project={project} unit={unit} />
    </div>
  );
}
