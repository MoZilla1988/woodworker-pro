// The project's name and saved/unsaved light in the menu bar, the recent
// projects list, and the small windows that go with saving and opening.

import { useEffect, useState } from 'react';
import { canSaveInPlace, openProject, openRecent, removeRecent, saveProject, saveProjectAs, setFilePrompt, useFiles, type RecentProject } from '../app/projectFiles';
import { commit, getState, useApp } from '../app/store';
import { fileNameFor } from '../lib/projectFile';
import { Icon } from './icons';
import './project.css';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = mac ? '⌘' : 'Ctrl';

function when(t: number | null): string {
  if (!t) return '';
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `today at ${time}`;
  const y = new Date(today.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return `yesterday at ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })} at ${time}`;
}

/** Menu bar, right side: the project name (click to rename) and whether it is saved. */
export function ProjectName() {
  const name = useApp((s) => s.project.name);
  const hasDocs = useApp((s) => s.project.docs.length > 0);
  const dirty = useFiles((f) => f.dirty);
  const fileName = useFiles((f) => f.fileName);
  const savedAt = useFiles((f) => f.savedAt);
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    const v = draft?.trim();
    if (v && v !== name) commit({ ...getState().project, name: v });
    setDraft(null);
  };
  const state = !hasDocs ? 'empty' : !dirty ? 'saved' : fileName ? 'changed' : 'never';
  const text = { empty: '', saved: `Saved to ${fileName ?? 'a file'}`, changed: 'Unsaved changes', never: 'Not saved to a file yet' }[state];
  const tip = {
    empty: '',
    saved: `Everything is in ${fileName ?? 'the file'}${savedAt ? `, saved ${when(savedAt)}` : ''}.`,
    changed: `There are changes since ${fileName} was saved${savedAt ? ` ${when(savedAt)}` : ''}. Press ${MOD}+S to save. (A copy is also kept in this browser.)`,
    never: `This project is only kept in this browser so far. Press ${MOD}+S to save it to a file on your computer.`,
  }[state];
  return (
    <div className="project-bar">
      <input
        className="project-name-input"
        aria-label="Project name"
        title="Project name (click to rename)"
        value={draft ?? name}
        size={Math.max(8, Math.min(32, (draft ?? name).length + 1))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setDraft(null);
            e.stopPropagation();
          }
        }}
      />
      {text && (
        <button className={`save-state ${state}`} title={tip} aria-label={`${text}. ${tip}`} onClick={() => state !== 'saved' && void saveProject()}>
          <i />
          {text}
        </button>
      )}
    </div>
  );
}

function RecentRows({ recents, currentId }: { recents: RecentProject[]; currentId: string }) {
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <div className="recent-list">
      {recents.map((r) => (
        <div key={r.id} className="recent-row">
          <button className="recent-open" onClick={() => openRecent(r.id)} title={r.id === currentId ? 'This project is open now' : 'Open this project'}>
            <Icon name="assembly" size={22} />
            <span className="recent-text">
              <b>{r.name}</b>
              {r.id === currentId && <em> (open now)</em>}
              <small>
                {r.docs} document{r.docs === 1 ? '' : 's'} · changed {when(r.updatedAt)} · {r.fileName ? `${r.dirty ? 'has changes not yet in' : 'saved to'} ${r.fileName}` : 'kept in this browser only'}
              </small>
            </span>
          </button>
          {r.id !== currentId &&
            (asking === r.id ? (
              <span className="recent-ask">
                Remove from this browser?{r.fileName ? '' : ' It was never saved to a file.'}
                <button onClick={() => void removeRecent(r.id)}>Remove</button>
                <button onClick={() => setAsking(null)}>Keep</button>
              </span>
            ) : (
              <button className="recent-x" aria-label={`Remove ${r.name} from the list`} title="Remove from this list (files on your computer are not touched)" onClick={() => setAsking(r.id)}>
                ×
              </button>
            ))}
        </div>
      ))}
    </div>
  );
}

/** First screen, under the New Document choices: open a file or carry on with a recent project. */
export function WelcomeProjects() {
  const recents = useFiles((f) => f.recents);
  const id = useFiles((f) => f.id);
  const others = recents.filter((r) => r.id !== id);
  return (
    <>
      <h4>Or open a project</h4>
      <div className="doc-list">
        <button onClick={openProject}>
          <Icon name="open" size={18} /> Open a project file from this computer…
        </button>
      </div>
      {others.length > 0 && (
        <>
          <h4>Recent projects</h4>
          <RecentRows recents={others.slice(0, 6)} currentId={id} />
        </>
      )}
    </>
  );
}

function Window({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    // Escape closes this window and nothing behind it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="modal-back file-modal" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <span>{title}</span>
          <button aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

function SaveName({ name, done }: { name: string; done: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  const ok = () => done(value.trim() || name);
  return (
    <Window title="Save Project As" onClose={() => done(null)}>
      <p>Name this project. It is saved to your Downloads folder as a file you can move, back up or send to someone.</p>
      <input className="wide-input" aria-label="File name" autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok()} onFocus={(e) => e.target.select()} />
      <p className="hint">
        File: {fileNameFor(value.trim() || name)}. This browser cannot write over a file it saved earlier, so every save makes a new copy; Chrome and Edge save over the same file.
      </p>
      <div className="modal-actions">
        <button onClick={() => done(null)}>Cancel</button>
        <button className="primary" onClick={ok}>
          Save
        </button>
      </div>
    </Window>
  );
}

/** The windows for saving and opening. Shown on top of everything else. */
export function ProjectDialogs() {
  const prompt = useFiles((f) => f.prompt);
  const recents = useFiles((f) => f.recents);
  const id = useFiles((f) => f.id);
  const fileName = useFiles((f) => f.fileName);
  const name = useApp((s) => s.project.name);
  if (!prompt) return null;
  const close = () => setFilePrompt(null);
  switch (prompt.kind) {
    case 'unsaved':
      return (
        <Window title="Save changes?" onClose={close}>
          <p>
            <b>{name}</b> has changes that are not saved to {fileName ? <b>{fileName}</b> : 'a file'} yet. Save them before you {prompt.what}?
          </p>
          <p className="hint">If you do not save, the changes are not lost: this browser keeps its own copy, which you can get back from File &gt; Open Recent.</p>
          <div className="modal-actions">
            <button onClick={close}>Cancel</button>
            <button
              onClick={() => {
                close();
                prompt.then();
              }}
            >
              Don&apos;t Save
            </button>
            <button
              className="primary"
              autoFocus
              onClick={() => {
                close();
                void saveProject().then((saved) => saved && prompt.then());
              }}
            >
              Save
            </button>
          </div>
        </Window>
      );
    case 'saveName':
      return <SaveName name={prompt.name} done={prompt.done} />;
    case 'converted':
      return (
        <Window title="Project from the earlier version" onClose={close}>
          <p>
            {prompt.fileName ? <b>{prompt.fileName}</b> : 'The design that was in this browser'} was made with the earlier version of the app. It has been converted so you can keep working on it here.
          </p>
          <ul className="notes">
            {prompt.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="hint">{prompt.fileName ? 'Your old file has not been changed.' : 'The old copy has not been changed.'} Save the project to keep the converted version{canSaveInPlace() ? '' : ' (it goes to your Downloads folder)'}.</p>
          <div className="modal-actions">
            <button onClick={close}>Later</button>
            <button
              className="primary"
              autoFocus
              onClick={() => {
                close();
                void saveProjectAs();
              }}
            >
              Save As…
            </button>
          </div>
        </Window>
      );
    case 'recent':
      return (
        <Window title="Open Recent" onClose={close} wide>
          {recents.length ? <RecentRows recents={recents} currentId={id} /> : <p>No projects yet. Every project you work on is kept in this browser and listed here.</p>}
          <p className="hint">These are the copies this browser keeps as you work. Clearing the browser&apos;s site data removes them, so save important projects to a file as well.</p>
          <div className="modal-actions">
            <button onClick={openProject}>Open a file from this computer…</button>
            <button onClick={close}>Close</button>
          </div>
        </Window>
      );
  }
}
