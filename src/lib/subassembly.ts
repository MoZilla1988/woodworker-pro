// Saving an assembly on its own and inserting it into another project or
// assembly, like dragging a SolidWorks sub-assembly into a bigger assembly.
// An assembly is saved as an ordinary project file holding just its parts,
// sub-assemblies and mates, so any saved project can be inserted too.

import { allParts, assemblyTreeIds, findAssembly, nextAssemblyName, subAssemblies } from './assembly';
import { newId, type Assembly, type Board, type Mate, type Project } from './model';
import { boxAround } from './pose';
import type { Vec3 } from './quat';

/** An assembly with everything in it, as a project of its own (for saving to a file). */
export function exportAssembly(project: Project, id: string): Project | null {
  const top = findAssembly(project, id);
  if (!top) return null;
  const tree = assemblyTreeIds(project, id);
  const boards = allParts(project, id);
  const inside = new Set(boards.map((b) => b.id));
  const assemblies = (project.assemblies ?? [])
    .filter((a) => tree.has(a.id))
    .map((a) => {
      const na: Assembly = { ...a, mates: a.mates.filter((m) => inside.has(m.part.id) && inside.has(m.target.id)) };
      if (a.id === id) {
        delete na.parentId;
        delete na.fixed;
      }
      return na;
    });
  const used = new Set(boards.map((b) => b.material));
  return {
    version: 1,
    name: top.name,
    materials: project.materials.filter((m) => used.has(m.name)),
    boards,
    assemblies,
  };
}

/** Right of everything already in the model, with a 2" gap. */
function freeX(project: Project): number {
  const box = boxAround(project.boards);
  return box ? box.max[0] + 2 * 25.4 : 0;
}

/**
 * Put a saved assembly (or any saved project) into this project as one
 * assembly, with new ids so it never clashes with what is here. A file with
 * one assembly and no loose parts goes in as that assembly; anything else is
 * wrapped in a new assembly named after the file. It goes inside `parentId`
 * when given, as a sub-assembly. It lands to the right of the model, or
 * `shift` mm from where it was saved.
 */
export function insertAssembly(
  project: Project,
  source: Project,
  parentId: string | null,
  shift?: Vec3,
): { project: Project; assemblyId: string } | null {
  if (source.boards.length === 0) return null;
  const ids = new Map<string, string>();
  const fresh = (old: string) => {
    if (!ids.has(old)) ids.set(old, newId());
    return ids.get(old)!;
  };
  // Sketch ids first, so cuts and extrudes can point at the new ones.
  for (const b of source.boards) for (const s of b.sketches ?? []) fresh(s.id);
  const groups = new Map<string, string>();
  const box = boxAround(source.boards)!;
  const move: Vec3 = shift ?? [freeX(project) - box.min[0], 0, 0];

  const boards: Board[] = source.boards.map((b) => {
    const nb: Board = {
      ...b,
      id: fresh(b.id),
      position: [b.position[0] + move[0], b.position[1] + move[1], b.position[2] + move[2]],
      sketches: b.sketches?.map((s) => ({ ...s, id: fresh(s.id) })),
      cuts: b.cuts?.map((c) => ({ ...c, id: newId(), sketchId: c.sketchId ? ids.get(c.sketchId) : undefined })),
    };
    if (!nb.sketches) delete nb.sketches;
    if (!nb.cuts) delete nb.cuts;
    if (b.source) {
      if (!groups.has(b.source.group)) groups.set(b.source.group, newId());
      nb.source = { ...b.source, group: groups.get(b.source.group)!, boardId: fresh(b.source.boardId) };
      if (b.source.sketchId) nb.source.sketchId = ids.get(b.source.sketchId) ?? newId();
    }
    return nb;
  });
  const remapMate = (m: Mate): Mate => ({ ...m, id: newId(), part: { ...m.part, id: fresh(m.part.id) }, target: { ...m.target, id: fresh(m.target.id) } });
  const known = new Set(source.assemblies?.map((a) => a.id) ?? []);
  let assemblies: Assembly[] = (source.assemblies ?? []).map((a) => {
    const na: Assembly = { ...a, id: fresh(a.id), mates: a.mates.map(remapMate) };
    if (a.parentId && known.has(a.parentId)) na.parentId = fresh(a.parentId);
    else delete na.parentId;
    return na;
  });
  for (const b of boards) {
    if (b.assemblyId && known.has(b.assemblyId)) b.assemblyId = ids.get(b.assemblyId) ?? fresh(b.assemblyId);
    else {
      delete b.assemblyId;
      delete b.fixed;
    }
  }
  // Mates to things that did not come along (a wall) are dropped.
  const inside = new Set(boards.map((b) => b.id));
  assemblies = assemblies.map((a) => ({ ...a, mates: a.mates.filter((m) => inside.has(m.part.id) && inside.has(m.target.id)) }));

  const tops = assemblies.filter((a) => !a.parentId);
  const loose = boards.filter((b) => !b.assemblyId);
  let top: Assembly;
  if (tops.length === 1 && loose.length === 0) {
    top = tops[0];
  } else {
    const taken = { ...project, assemblies: [...(project.assemblies ?? []), ...assemblies] };
    top = { id: newId(), name: source.name && source.name !== 'Untitled project' ? source.name : nextAssemblyName(taken), mates: [] };
    assemblies = assemblies.map((a) => (a.parentId ? a : { ...a, parentId: top.id }));
    loose.forEach((b, i) => {
      b.assemblyId = top.id;
      if (i === 0) b.fixed = true;
      else delete b.fixed;
    });
    if (loose.length === 0 && assemblies.some((a) => a.parentId === top.id)) {
      const first = assemblies.find((a) => a.parentId === top.id)!;
      assemblies = assemblies.map((a) => (a.id === first.id ? { ...a, fixed: true } : a));
    }
    assemblies.push(top);
  }
  // Into the parent: fixed if it is the first thing there, like SolidWorks' first component.
  const parentEmpty =
    !!parentId && !project.boards.some((b) => b.assemblyId === parentId) && subAssemblies(project, parentId).length === 0;
  // A second copy of the same assembly gets a number, like SolidWorks' "Drawer<2>".
  const names = new Set((project.assemblies ?? []).map((a) => a.name));
  let name = top.name;
  for (let n = 2; names.has(name); n++) name = `${top.name} (${n})`;
  assemblies = assemblies.map((a) => {
    if (a.id !== top.id) return a;
    const na: Assembly = { ...a, name };
    delete na.fixed;
    delete na.parentId;
    if (parentId && findAssembly(project, parentId)) {
      na.parentId = parentId;
      if (parentEmpty) na.fixed = true;
    }
    return na;
  });

  const materials = [...project.materials];
  for (const m of source.materials ?? []) if (!materials.some((x) => x.name === m.name)) materials.push(m);
  return {
    project: { ...project, materials, boards: [...project.boards, ...boards], assemblies: [...(project.assemblies ?? []), ...assemblies] },
    assemblyId: top.id,
  };
}

/** A copy of an assembly (with its sub-assemblies) in the same place it sits, beside the original. */
export function copyAssembly(project: Project, id: string): { project: Project; assemblyId: string } | null {
  const saved = exportAssembly(project, id);
  const a = findAssembly(project, id);
  if (!saved || !a || saved.boards.length === 0) return null;
  const box = boxAround(saved.boards)!;
  const all = boxAround(project.boards)!;
  const r = insertAssembly(project, saved, a.parentId ?? null, [all.max[0] + 2 * 25.4 - box.min[0], 0, 0]);
  if (!r) return null;
  // A copy keeps its original's name with "copy", and floats in its parent.
  return {
    assemblyId: r.assemblyId,
    project: {
      ...r.project,
      assemblies: r.project.assemblies!.map((x) => {
        if (x.id !== r.assemblyId) return x;
        const nx = { ...x, name: `${a.name} copy` };
        delete nx.fixed;
        return nx;
      }),
    },
  };
}
