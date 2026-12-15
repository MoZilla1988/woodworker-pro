// Multibody parts: Save Bodies turns each solid body of a part into a part of its own.

import { featureName, newAssembly, newId, newPart, uniqueName, type AssemblyDoc, type PartDoc } from '../lib/doc';
import { solidsOf } from '../lib/morebuild';
import { getBuilt } from './built';
import { activeDoc, commit, getState, toast, workPart } from './store';

/**
 * Save Bodies: every solid body of the multibody part becomes a new part (named after the body),
 * and a new assembly holds them all where they were drawn. The original part is left as it is.
 * The new parts are copies of the bodies as they are now; they do not follow later changes to the original.
 */
/** The name as it is when nothing else has it, numbered otherwise. */
const freeName = (name: string, taken: string[]): string => (taken.includes(name) ? uniqueName(name, taken) : name);

export function saveBodies(): void {
  const s = getState();
  const part = workPart() ?? activeDoc();
  if (!part || part.kind !== 'part') return;
  const built = getBuilt(part);
  const bodies = built?.bodies ?? [];
  if (!built?.shape || bodies.length < 2) {
    toast('Save Bodies needs a part with two or more solid bodies. Turn off "Merge result" when you extrude a board to keep it as its own body.');
    return;
  }
  const solids = solidsOf(built.shape);
  if (solids.length !== bodies.length) return;
  let project = s.project;
  const parts: PartDoc[] = [];
  solids.forEach((solid, i) => {
    const taken = [...project.docs, ...parts].map((d) => d.name);
    const base = newPart(project, freeName(`${part.name} ${bodies[i].name ?? `Body${i + 1}`}`, taken));
    parts.push({
      ...base,
      material: part.material,
      ...(part.grain ? { grain: part.grain } : {}),
      features: [{ type: 'import', id: newId('f'), name: featureName(base, 'import'), brep: solid.serialize() as string }],
    });
  });
  project = { ...project, docs: [...project.docs, ...parts] };
  const asm: AssemblyDoc = {
    ...newAssembly(project, freeName(`${part.name} Assembly`, project.docs.map((d) => d.name))),
    components: parts.map((p) => ({ id: newId('c'), ref: p.id, pos: [0, 0, 0], quat: [0, 0, 0, 1], fixed: true })),
  };
  commit({ ...project, docs: [...project.docs, asm] }, { open: [...s.open, asm.id], active: asm.id, tab: 'Assembly', sel: [], cmd: null, context: null });
  toast(`Saved ${parts.length} bodies as parts and put them together in ${asm.name}.`);
}
