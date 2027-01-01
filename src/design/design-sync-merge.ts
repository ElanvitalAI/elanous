/**
 * Two computers changed one document. `base` is what both had. Different layers, frames, steps, pages and colours come together; what both
 * changed in two ways is named in `clashes` and holds their value: the caller keeps my whole version as a document of its own.
 * A removal never wins over a change.
 */
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type Obj = { readonly [key: string]: Json };
const isObj = (value: unknown): value is Obj => !!value && typeof value === 'object' && !Array.isArray(value);

/** The same content is the same text, whatever order its keys were written in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  if (isObj(value)) return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join()}}`;
  return JSON.stringify(value) ?? 'null';
}
const same = (a: unknown, b: unknown): boolean => a === b || (a !== undefined && b !== undefined && canonical(a) === canonical(b));

const byId = (value: unknown): value is readonly (Obj & { readonly id: string })[] =>
  Array.isArray(value) && value.every(item => isObj(item) && typeof item.id === 'string') && new Set(value.map(item => (item as { id: string }).id)).size === value.length;
/** What one press changes on this computer only, and what a check wrote: never a reason for two documents. */
const QUIET: ReadonlySet<string> = new Set(['activeDevice', 'verification']);
const LAYERS: ReadonlySet<string> = new Set(['layers', 'children']);

export function mergeDocuments(base: unknown, mine: unknown, theirs: unknown): { readonly merged: unknown; readonly clashes: readonly string[] } {
  const clashes: string[] = [];
  const both = (was: Json | undefined, my: Json | undefined, their: Json | undefined, key: string, at: string): Json | undefined => {
    if (same(my, their) || same(was, their)) return my;
    if (same(was, my)) return their;
    if (my === undefined) return their;
    if (their === undefined) return my;
    if (key === 'updatedAt') return String(my) > String(their) ? my : their;
    if (key === 'archivedAt' || QUIET.has(key)) return their;
    if (byId(my) && byId(their) && (was === undefined || byId(was))) return list(was ?? [], my, their, key, at);
    if (isObj(my) && isObj(their) && (was === undefined || isObj(was))) return fields(was ?? {}, my, their, at);
    clashes.push(at);
    return their;
  };
  const fields = (was: Obj, my: Obj, their: Obj, at: string): Obj => {
    const out: Record<string, Json> = {};
    for (const key of new Set([...Object.keys(their), ...Object.keys(my)])) {
      const value = both(was[key], my[key], their[key], key, `${at}/${key}`);
      if (value !== undefined) out[key] = value;
    }
    return out;
  };
  /** A layer is one thing: two changes of it are two versions, even when they touch different sides of it. The layers inside it are their own. */
  const layer = (was: Obj, my: Obj, their: Obj, at: string): Obj => {
    const { children: _a, ...wasOwn } = was, { children: _b, ...myOwn } = my, { children: _c, ...theirOwn } = their;
    if (!same(myOwn, theirOwn) && !same(wasOwn, myOwn) && !same(wasOwn, theirOwn)) clashes.push(at);
    const own = same(wasOwn, theirOwn) ? myOwn : theirOwn, children = both(was.children, my.children, their.children, 'children', `${at}/children`);
    return { ...own, ...(children === undefined ? {} : { children }) };
  };
  const list = (was: readonly Obj[], my: readonly Obj[], their: readonly Obj[], key: string, at: string): Json => {
    const of = (items: readonly Obj[]) => new Map(items.map(item => [item.id as string, item])), [w, m, t] = [of(was), of(my), of(their)];
    const order = (items: ReadonlyMap<string, Obj>) => [...items.keys()].filter(id => w.has(id) && m.has(id) && t.has(id)).join('\n');
    const [first, second] = order(m) === order(w) ? [t, m] : [m, t], ids = [...first.keys()];
    let last = -1;
    for (const id of second.keys()) { const found = ids.indexOf(id); if (found < 0) ids.splice(++last, 0, id); else last = found; }
    const out: Json[] = [];
    for (const id of ids) {
      const before = w.get(id), here = m.get(id), there = t.get(id);
      if (!here || !there) {
        const left = (here ?? there)!;
        if (!before || !same(before, left)) out.push(left); // new, or changed on one side while the other took it out
        continue;
      }
      out.push(LAYERS.has(key) ? layer(before ?? {}, here, there, `${at}/${id}`) : both(before, here, there, '', `${at}/${id}`)!);
    }
    return out;
  };
  return { merged: both(base as Json, mine as Json, theirs as Json, '', ''), clashes };
}
