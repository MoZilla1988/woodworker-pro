// The ConfigurationManager: variations of a part (sizes, features switched
// off), and the exploded view of an assembly.

import { useState } from 'react';
import { animateExplode } from '../app/assemblyActions';
import { startExplode } from '../app/commands';
import { activeDoc, commitDoc, setState, toast, useApp, workPart } from '../app/store';
import { newId } from '../lib/doc';
import { Icon } from './icons';

export function ConfigManager() {
  useApp((s) => s.project);
  const explodeT = useApp((s) => s.explodeT);
  const [renaming, setRenaming] = useState<string | null>(null);
  const part = workPart();
  const doc = activeDoc();
  if (part) {
    return (
      <div className="tree config">
        <div className="tree-row">
          <Icon name="part" size={17} /> <span className="tree-label">{part.name} Configuration(s)</span>
        </div>
        {part.configs.map((c, i) => (
          <div
            key={c.id}
            className={`tree-row${c.id === part.activeConfig ? ' sel' : ''}`}
            style={{ paddingLeft: 26 }}
            title="Double-click to show this configuration"
            onDoubleClick={() => commitDoc({ ...part, activeConfig: c.id })}
          >
            <Icon name="config" size={17} />
            {renaming === c.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={c.name}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  setRenaming(null);
                  if (name && !part.configs.some((x) => x.id !== c.id && x.name === name)) commitDoc({ ...part, configs: part.configs.map((x) => (x.id === c.id ? { ...x, name } : x)) });
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            ) : (
              <span className="tree-label">
                {c.name}
                {c.id === part.activeConfig ? ' [ active ]' : ''}
              </span>
            )}
            {i > 0 && renaming !== c.id && (
              <span className="row-actions">
                <button title="Rename" onClick={() => setRenaming(c.id)}>
                  ✎
                </button>
                <button
                  title="Delete this configuration"
                  onClick={() => {
                    const configs = part.configs.filter((x) => x.id !== c.id);
                    commitDoc({ ...part, configs, activeConfig: part.activeConfig === c.id ? configs[0].id : part.activeConfig });
                  }}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        ))}
        <div className="config-actions">
          <button
            onClick={() => {
              let n = part.configs.length;
              while (part.configs.some((c) => c.name === `Configuration${n}`)) n++;
              const c = { id: newId('c'), name: `Configuration${n}`, dims: {}, suppressed: {} };
              commitDoc({ ...part, configs: [...part.configs, c], activeConfig: c.id });
              toast(`${c.name} is active. Sizes you change in the design table, and features you suppress now, apply to it only.`);
            }}
          >
            Add Configuration
          </button>
          <button onClick={() => setState({ dialog: 'designTable' })}>Design Table…</button>
        </div>
        <div className="pm-note">A configuration is a variation of the part in the same file, for example a short and a long rail. Double-click one to show it. Assemblies and drawings can each use a different one.</div>
      </div>
    );
  }
  if (doc?.kind === 'assembly') {
    return (
      <div className="tree config">
        <div className="tree-row">
          <Icon name="assembly" size={17} /> <span className="tree-label">{doc.name} Configuration(s)</span>
        </div>
        <div className="tree-row sel" style={{ paddingLeft: 26 }}>
          <Icon name="config" size={17} /> <span className="tree-label">Default [ active ]</span>
        </div>
        {doc.explode.length > 0 && (
          <div className="tree-row" style={{ paddingLeft: 46 }} title="Double-click to explode or collapse" onDoubleClick={() => animateExplode(explodeT > 0.5 ? 0 : 1)}>
            <Icon name="explode" size={17} /> <span className="tree-label">ExplView1 ({doc.explode.length} steps)</span>
          </div>
        )}
        <div className="config-actions">
          <button onClick={startExplode}>{doc.explode.length ? 'Edit Exploded View' : 'New Exploded View'}</button>
          {doc.explode.length > 0 && (
            <>
              <button onClick={() => animateExplode(1, 1600)}>Animate explode</button>
              <button onClick={() => animateExplode(0, 1600)}>Animate collapse</button>
            </>
          )}
        </div>
      </div>
    );
  }
  return <div className="tree tree-empty">Configurations belong to parts and assemblies.</div>;
}
