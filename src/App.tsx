// The Liquidworks window, laid out like SolidWorks: menu bar,
// CommandManager, the manager pane on the left (FeatureManager design tree,
// PropertyManager, ConfigurationManager), the graphics area and the status bar.

import { useEffect } from 'react';
import { redoSketch, sketchTool, undoSketch, viewBus } from './app/actions';
import { confirmCommand, deleteSelection, escapeCommand, rebuild } from './app/commands';
import { openProject, saveProject, saveProjectAs } from './app/io';
import { activeDoc, getState, redo, setState, solveAll, undo, useApp } from './app/store';
import { loadKernel } from './lib/kernel';
import { CommandManager } from './ui/CommandManager';
import { ConfigManager } from './ui/ConfigManager';
import { Dialogs } from './ui/Dialogs';
import { DrawingSelection } from './ui/DrawingPanels';
import { DrawingSheet } from './ui/DrawingSheet';
import { FeatureTree } from './ui/FeatureTree';
import { ManagerSplitter, useManagerWidth } from './ui/ManagerSplitter';
import { Icon } from './ui/icons';
import { DocTabs, MenuBar, StatusBar } from './ui/MenuBar';
import { ProjectDialogs } from './ui/ProjectUI';
import { PropertyManager } from './ui/PropertyManager';
import { Viewport } from './view3d/Viewport';

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'] as const;

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = !!(e.target as HTMLElement).closest('input, select, textarea');
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        if (typing) return;
        e.preventDefault();
        // Inside an open sketch, undo and redo step through what was drawn.
        if (getState().sketch && !getState().cmd) e.shiftKey ? redoSketch() : undoSketch();
        else if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === 'y' && !typing) {
        e.preventDefault();
        if (getState().sketch && !getState().cmd) redoSketch();
        else redo();
        return;
      }
      if (mod && key === 's') {
        e.preventDefault();
        void (e.shiftKey ? saveProjectAs() : saveProject());
        return;
      }
      if (mod && key === 'o') {
        e.preventDefault();
        void openProject();
        return;
      }
      if (mod && e.altKey && key === 'n') {
        e.preventDefault();
        setState({ dialog: 'new' });
        return;
      }
      if (mod && key === 'b') {
        e.preventDefault();
        rebuild();
        return;
      }
      if (mod && /^[1-8]$/.test(e.key) && activeDoc()?.kind !== 'drawing') {
        e.preventDefault();
        if (e.key === '8') viewBus.emit({ t: 'normalTo' });
        else viewBus.emit({ t: 'orient', which: VIEWS[Number(e.key) - 1] });
        return;
      }
      if (e.key === 'Escape') {
        if (getState().dialog && getState().project.docs.length) setState({ dialog: null });
        else if (!getState().sketch || getState().cmd) escapeCommand();
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (e.key === 'Enter' && getState().cmd && !(e.target as HTMLElement).closest('textarea, select, button')) {
        // In a number box Enter first applies the value (its own handler), then confirms.
        setTimeout(confirmCommand, 0);
        return;
      }
      if (typing || mod) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeDoc()?.kind === 'drawing') return; // the sheet handles its own
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (key === 'f' && activeDoc()?.kind !== 'drawing') viewBus.emit({ t: 'fit' });
      if (getState().sketch && !getState().cmd) {
        if (key === 'l') sketchTool('line');
        else if (key === 'c') sketchTool('circle');
        else if (key === 'r') sketchTool('rect');
        else if (key === 'd') sketchTool('dimension');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export default function App() {
  const leftTab = useApp((s) => s.leftTab);
  const active = useApp((s) => s.active);
  const cmd = useApp((s) => s.cmd);
  useApp((s) => s.project);
  const doc = activeDoc();
  useShortcuts();

  useEffect(() => {
    loadKernel()
      .then(() => {
        const solved = solveAll(getState().project);
        setState({ kernel: 'ready', project: solved.project, mateStatus: solved.status });
      })
      .catch((err) => {
        console.error(err);
        setState({ kernel: 'error' });
      });
  }, []);

  const [managerWidth, setManagerWidth] = useManagerWidth();
  const tabs: [typeof leftTab, string, string][] = [
    ['tree', 'tree', 'FeatureManager design tree'],
    ['pm', 'pm', 'PropertyManager'],
    ['config', 'config', 'ConfigurationManager'],
  ];

  return (
    <div className="app" onContextMenu={(e) => e.preventDefault()}>
      <MenuBar />
      <CommandManager />
      <DocTabs />
      <div className="main">
        <aside className="manager" style={{ width: managerWidth }}>
          <div className="manager-tabs" role="tablist">
            {tabs.map(([id, icon, title]) => (
              <button key={id} role="tab" aria-selected={leftTab === id} aria-label={title} title={title} className={leftTab === id ? 'on' : ''} onClick={() => setState({ leftTab: id })}>
                <Icon name={icon} size={18} />
              </button>
            ))}
          </div>
          <div className="manager-body">
            {leftTab === 'tree' && <FeatureTree />}
            {leftTab === 'pm' && (doc?.kind === 'drawing' && !cmd ? <DrawingSelection /> : <PropertyManager />)}
            {leftTab === 'config' && <ConfigManager />}
          </div>
        </aside>
        <ManagerSplitter width={managerWidth} onChange={setManagerWidth} />
        <div className="graphics">
          {doc?.kind === 'drawing' ? <DrawingSheet key={active} /> : <Viewport />}
          {/* The flyout FeatureManager tree: while a PropertyManager covers the tree, it shows here so planes, sketches and features can still be picked. */}
          {cmd && leftTab === 'pm' && doc && doc.kind !== 'drawing' && (
            <div className="flyout" onPointerDown={(e) => e.stopPropagation()}>
              <FeatureTree />
            </div>
          )}
        </div>
      </div>
      <StatusBar />
      <Dialogs />
      <ProjectDialogs />
    </div>
  );
}
