// Loads the OpenCascade CAD kernel (through Replicad). It is about 20 MB, so
// it is fetched once, the first time a solid has to be built.

export type Replicad = typeof import('replicad');

let replicad: Replicad | null = null;
let loading: Promise<Replicad> | null = null;

export function loadKernel(): Promise<Replicad> {
  loading ??= (async () => {
    const [{ default: opencascade }, wasm, rep] = await Promise.all([
      import('replicad-opencascadejs'),
      import('replicad-opencascadejs/wasm?url'),
      import('replicad'),
    ]);
    const OC = await opencascade({ locateFile: () => wasm.default });
    rep.setOC(OC);
    replicad = rep;
    return rep;
  })();
  return loading;
}

/** For tests running in Node, which load the kernel from disk themselves. */
export function setKernelForTests(rep: Replicad): void {
  replicad = rep;
}

export function kernelReady(): boolean {
  return replicad !== null;
}

export function kernel(): Replicad {
  if (!replicad) throw new Error('CAD kernel not loaded');
  return replicad;
}
