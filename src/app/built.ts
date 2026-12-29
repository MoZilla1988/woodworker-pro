// Built solids for the screen. Parts are immutable, so a part object that has
// not changed is never rebuilt.

import { buildPart, type BuiltPart } from '../lib/build';
import type { Feature, Id, PartDoc } from '../lib/doc';
import { basePart } from '../lib/joinery';
import { kernelReady } from '../lib/kernel';

const cache = new WeakMap<PartDoc, Map<string, BuiltPart>>();

export function getBuilt(part: PartDoc, configId?: Id): BuiltPart | null {
  if (!kernelReady()) return null;
  let per = cache.get(part);
  if (!per) {
    per = new Map();
    cache.set(part, per);
  }
  const key = configId ?? part.activeConfig;
  let b = per.get(key);
  if (!b) {
    try {
      b = buildPart(part, { configId: key });
    } catch (err) {
      console.error('build failed', err);
      return null;
    }
    per.set(key, b);
  }
  return b;
}

/** The part without its woodworking joints: what mates and the joints themselves are worked out from. */
export const getBuiltBase = (part: PartDoc, configId?: Id): BuiltPart | null => {
  const b = getBuilt(basePart(part), configId);
  if (!b) return b;
  // A face picked on the finished part may have been made by a joint (a tenon cheek). The joints are
  // left out here on purpose, so "its maker is not built" must not count as "gone".
  let loose = looseBase.get(b);
  if (!loose) looseBase.set(b, (loose = { ...b, alive: undefined }));
  return loose;
};
const looseBase = new WeakMap<BuiltPart, BuiltPart>();

/** Build with a different rollback point, or with extra features on top (live previews). Not cached per part. */
export function getBuiltWith(part: PartDoc, opts: { upTo?: number; preview?: Feature[] }): BuiltPart | null {
  if (!kernelReady()) return null;
  try {
    return buildPart(part, { upTo: opts.upTo, preview: opts.preview });
  } catch (err) {
    console.error('preview build failed', err);
    return null;
  }
}
