// Equations and Global Variables, as in SolidWorks' Tools > Equations:
//   "Width" = 600
//   "D1@Sketch1" = "Width" / 2 - 18
// Names in double quotes are global variables or dimensions ("D1@Sketch1").
// Lengths are typed in the units the equations were written in (mm or in).

import type { PartDoc } from './doc';

export interface Equation {
  /** A global variable name, or a dimension key like "D1@Sketch1". */
  name: string;
  expr: string;
}

type Tok = { t: 'num'; v: number } | { t: 'name'; v: string } | { t: 'op'; v: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: (d) => Math.sin((d * Math.PI) / 180),
  cos: (d) => Math.cos((d * Math.PI) / 180),
  tan: (d) => Math.tan((d * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI,
  acos: (x) => (Math.acos(x) * 180) / Math.PI,
  atn: (x) => (Math.atan(x) * 180) / Math.PI,
  atan: (x) => (Math.atan(x) * 180) / Math.PI,
  sqr: Math.sqrt,
  sqrt: Math.sqrt,
  abs: Math.abs,
  int: Math.trunc,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  exp: Math.exp,
  log: Math.log,
  sgn: Math.sign,
};

function tokens(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"') {
      const j = src.indexOf('"', i + 1);
      if (j < 0) throw new Error('A name in quotes is not closed.');
      out.push({ t: 'name', v: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      out.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_@.]*/.exec(src.slice(i));
    if (id) {
      out.push({ t: 'name', v: id[0] });
      i += id[0].length;
      continue;
    }
    if ('+-*/^(),'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    throw new Error(`"${c}" is not understood in an equation.`);
  }
  return out;
}

/** Work out an expression. `lookup` gives the value of a quoted name (or throws). */
export function evaluate(src: string, lookup: (name: string) => number): number {
  const ts = tokens(src);
  let i = 0;
  const peek = () => ts[i];
  const eat = (v: string) => {
    const t = ts[i];
    if (t?.t === 'op' && t.v === v) {
      i++;
      return true;
    }
    return false;
  };
  const expr = (): number => {
    let v = term();
    for (;;) {
      if (eat('+')) v += term();
      else if (eat('-')) v -= term();
      else return v;
    }
  };
  const term = (): number => {
    let v = unary();
    for (;;) {
      if (eat('*')) v *= unary();
      else if (eat('/')) {
        const d = unary();
        if (d === 0) throw new Error('Division by zero.');
        v /= d;
      } else return v;
    }
  };
  // A minus sign in front binds looser than ^, as in SolidWorks and Excel's VBA: -2^2 is -4.
  const unary = (): number => {
    if (eat('-')) return -unary();
    if (eat('+')) return unary();
    return power();
  };
  const power = (): number => {
    const b = atom();
    if (eat('^')) return b ** unary();
    return b;
  };
  const atom = (): number => {
    const t = peek();
    if (!t) throw new Error('The equation ends too soon.');
    if (t.t === 'num') {
      i++;
      return t.v;
    }
    if (t.t === 'name') {
      i++;
      const f = FUNCS[t.v.toLowerCase()];
      if (f && peek()?.t === 'op' && peek()?.v === '(') {
        i++;
        const args = [expr()];
        while (eat(',')) args.push(expr());
        if (!eat(')')) throw new Error('A ")" is missing.');
        return f(...args);
      }
      if (t.v.toLowerCase() === 'pi') return Math.PI;
      return lookup(t.v);
    }
    if (eat('(')) {
      const v = expr();
      if (!eat(')')) throw new Error('A ")" is missing.');
      return v;
    }
    throw new Error(`"${t.v}" is in the wrong place.`);
  };
  const v = expr();
  if (i < ts.length) throw new Error('There is something extra at the end of the equation.');
  if (!Number.isFinite(v)) throw new Error('The equation does not give a number.');
  return v;
}

export interface EquationResult {
  /** Global variables, in the units they were written in. */
  globals: Record<string, number>;
  /** Driven dimensions in model units (mm, or degrees for angles). */
  dims: Record<string, number>;
  errors: Record<string, string>;
}

/**
 * Solve a part's equations. `current` gives each dimension's value now (model
 * units) and whether it is an angle or a count (not scaled by units).
 */
export function solveEquations(globals: Equation[], equations: Equation[], current: { key: string; value: number; plain?: boolean }[], unit: 'mm' | 'in'): EquationResult {
  const toModel = unit === 'in' ? 25.4 : 1;
  const out: EquationResult = { globals: {}, dims: {}, errors: {} };
  const plain = new Map(current.map((d) => [d.key, !!d.plain]));
  const now = new Map(current.map((d) => [d.key, d.value]));
  const gNames = new Set(globals.map((g) => g.name));
  const stack: string[] = [];
  const gv = (name: string): number => {
    if (name in out.globals) return out.globals[name];
    const g = globals.find((x) => x.name === name);
    if (!g) throw new Error(`"${name}" is not a global variable or dimension.`);
    if (stack.includes(name)) throw new Error(`"${name}" depends on itself.`);
    stack.push(name);
    try {
      const v = evaluate(g.expr, look);
      out.globals[name] = v;
      return v;
    } finally {
      stack.pop();
    }
  };
  // A dimension seen from an equation, in the equation's units.
  const dv = (key: string): number => {
    if (key in out.dims) return out.dims[key] / (plain.get(key) ? 1 : toModel);
    const eq = equations.find((e) => e.name === key);
    if (eq) {
      if (stack.includes(key)) throw new Error(`"${key}" depends on itself.`);
      stack.push(key);
      try {
        const v = evaluate(eq.expr, look);
        out.dims[key] = plain.get(key) ? v : v * toModel;
        return v;
      } finally {
        stack.pop();
      }
    }
    const v = now.get(key);
    if (v === undefined) throw new Error(`"${key}" is not a global variable or dimension.`);
    return v / (plain.get(key) ? 1 : toModel);
  };
  const look = (name: string): number => (gNames.has(name) ? gv(name) : dv(name));
  for (const g of globals) {
    try {
      gv(g.name);
    } catch (e) {
      out.errors[g.name] = (e as Error).message;
    }
  }
  for (const eq of equations) {
    try {
      if (!now.has(eq.name)) throw new Error(`There is no dimension called "${eq.name}".`);
      dv(eq.name);
    } catch (e) {
      out.errors[eq.name] = (e as Error).message;
    }
  }
  return out;
}

/** Global variable names must be plain words; dimension keys have an @. */
export const isGlobalName = (n: string): boolean => /^[A-Za-z_][A-Za-z0-9_ ]*$/.test(n.trim());

export const hasEquations = (p: PartDoc): boolean => !!(p.globals?.length || p.equations?.length);
