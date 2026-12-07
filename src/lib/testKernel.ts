// Loads the real OpenCascade kernel in Node for tests.
import { createRequire } from 'node:module';
import opencascade from 'replicad-opencascadejs';
import * as replicad from 'replicad';
import { setKernelForTests } from './kernel';

let ready: Promise<void> | null = null;

export function loadTestKernel(): Promise<void> {
  ready ??= (async () => {
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve('replicad-opencascadejs/wasm');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const OC = await (opencascade as any)({ locateFile: () => wasmPath });
    replicad.setOC(OC);
    setKernelForTests(replicad);
  })();
  return ready;
}
