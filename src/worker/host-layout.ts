// HOST-LAYOUT-YAML (0.4.12 P0 · 대표 12-11 09:0x «본부 제외 호스트 디렉토리 편제 · 손탭·함대가 중구난방으로 디렉토리를 만들지 않게 ·
// 정책·로직으로 강제») — the ONE resolver for where Elanous work lives in a non-HQ host's home.
//
// S: five policies / code sites each named their own home top-level (~/fleet-repo · ~/fleet-work · ~/.elanous-remote-universes ·
//    ~/.elanous-hq* · ~/outbox) and hands / sessions picked the rest on the spot (RCA seat-state/OP/HOST-DIR-LAYOUT-RCA-1211.md).
// C: no single place decided a host path, so nothing could move them together or tell an owned directory from litter.
// Q: how does every producer get its path from one decision?
// A: graphs/policies/elan-workdir.yaml `host_layout` (root ⊕ kind → dir template ⊕ `current` rows for sub-trees not yet migrated)
//    and this pure resolver. Producers name a kind; the policy decides the path. HOST-LAYOUT-MIGRATE deletes `current` rows.
//
// 세 얼굴: 관측 = `eln host path <kind> --json` (kind · owner · id · path · source: layout|current) /
//          판단 근거 = host_layout in elan-workdir.yaml / 수복과 인계 = a bad kind · owner · id is refused with the allowed shape.
import { homedir } from 'node:os';
import { join } from 'node:path';
import workdirDoc from '../../graphs/policies/elan-workdir.yaml';

export const HOST_LAYOUT_KINDS = ['repo', 'universes', 'work', 'worktrees', 'evidence', 'outbox', 'cache', 'hq', 'tmp', 'quarantine'] as const;
export type HostLayoutKind = (typeof HOST_LAYOUT_KINDS)[number];

export interface HostLayout {
  /** `~/…` — the single visible root for Elanous work on a host. */
  readonly root: string;
  /** kind → template under root (`work/<owner>/<id>`). */
  readonly dirs: Readonly<Record<HostLayoutKind, string>>;
  /** path under root → `~/…` where that sub-tree still lives until migration (longest prefix wins). */
  readonly current: Readonly<Record<string, string>>;
  readonly toolDotdirs?: readonly string[];
}

export interface HostPathOpts { readonly owner?: string; readonly id?: string }
export interface HostPathResolution { readonly kind: HostLayoutKind; readonly owner: string | null; readonly id: string | null; readonly path: string; readonly source: 'layout' | 'current' }

const SEG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
/** a sub-path segment under a resolved kind (dot dirs such as .universe-cache allowed · never . or ..) */
const SUB = /^[A-Za-z0-9._-]+$/u;
const PLACEHOLDERS = new Set(['<owner>', '<id>']);
/** The fixed folders under work/<owner>/ (elan-workdir.yaml host_layout.dirs): a job folder beside them may not take their names. */
const OWNER_FIXED = new Set(['worktrees', 'tmp', 'logs', 'out']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const homeRel = (v: unknown): string | null =>
  (typeof v === 'string' && /^~\/[^/]/u.test(v.trim()) && !v.trim().split('/').includes('..') ? v.trim().replace(/\/+$/u, '') : null);
const relTemplate = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const segs = v.trim().split('/');
  return segs.every((s) => PLACEHOLDERS.has(s) || SEG.test(s) || s === '_quarantine') && !segs.includes('..') ? segs.join('/') : null;
};

const isHostLayoutKind = (k: string): k is HostLayoutKind => (HOST_LAYOUT_KINDS as readonly string[]).includes(k);

/** Parse `host_layout` from an elan-workdir policy document — every missing or bad key is listed (no guessed layout). */
export function parseHostLayout(doc: unknown): { layout: HostLayout | null; errors: string[] } {
  const errors: string[] = [];
  const h = isObj(doc) && isObj(doc.host_layout) ? doc.host_layout : null;
  if (!h) return { layout: null, errors: ['host_layout: a mapping is required'] };
  const root = homeRel(h.root);
  if (!root) errors.push('host_layout.root: a ~/ path without ..');
  const d = isObj(h.dirs) ? h.dirs : {};
  const dirs = {} as Record<HostLayoutKind, string>;
  for (const k of HOST_LAYOUT_KINDS) {
    const t = relTemplate(d[k]);
    if (!t) errors.push(`host_layout.dirs.${k}: a relative template (segments or <owner>/<id>)`); else dirs[k] = t;
  }
  for (const k of Object.keys(d)) if (!isHostLayoutKind(k)) errors.push(`host_layout.dirs.${k}: unknown kind (${HOST_LAYOUT_KINDS.join('|')})`);
  const current: Record<string, string> = {};
  const c = h.current === undefined ? {} : isObj(h.current) ? h.current : null;
  if (!c) errors.push('host_layout.current: a mapping');
  for (const [k, v] of Object.entries(c ?? {})) {
    const p = homeRel(v);
    if (!k.split('/').every((s) => SEG.test(s) || s === '_quarantine')) errors.push(`host_layout.current.${k}: a path under root`);
    else if (!p) errors.push(`host_layout.current.${k}: a ~/ path without ..`);
    else current[k] = p;
  }
  const toolDotdirs = h.tool_dotdirs === undefined ? [] : h.tool_dotdirs;
  if (!Array.isArray(toolDotdirs) || !toolDotdirs.every(v => typeof v === 'string' && /^\.[A-Za-z0-9_-][A-Za-z0-9._-]*$/u.test(v))) errors.push('host_layout.tool_dotdirs: a list of dot-directory names');
  return errors.length ? { layout: null, errors } : { layout: { root: root!, dirs, current, toolDotdirs: toolDotdirs as string[] }, errors };
}

/** Home top-level names owned by the layout, including pre-migration locations. */
export function hostLayoutHomeDirs(layout: HostLayout = loadHostLayout()): string[] {
  const top = (p: string) => p.slice(2).split('/')[0]!;
  return [...new Set([top(layout.root), ...Object.values(layout.current).map(top), ...(layout.toolDotdirs ?? [])])].sort();
}

let cached: HostLayout | null = null;
/** The shipped layout (graphs/policies/elan-workdir.yaml · bundled). */
export function loadHostLayout(): HostLayout {
  if (cached) return cached;
  const r = parseHostLayout(workdirDoc);
  if (!r.layout) throw new Error(`elan-workdir.yaml: ${r.errors.join('; ')}`);
  cached = r.layout;
  return cached;
}

const seg = (v: string | undefined, what: string): string | null => {
  if (v === undefined || v === '') return null;
  if (!SEG.test(v)) throw new Error(`host path: ${what} «${v}» must match ${SEG.source} (no / · no ..)`);
  return v;
};

/** Resolve a kind to its host path (`~/…` — home-relative, so the same answer holds on any host). */
export function resolveHostPath(kind: string, opts: HostPathOpts = {}, layout: HostLayout = loadHostLayout()): HostPathResolution {
  if (!isHostLayoutKind(kind)) throw new Error(`host path: unknown kind «${kind}» (${HOST_LAYOUT_KINDS.join('|')})`);
  const owner = seg(opts.owner, 'owner'); const id = seg(opts.id, 'id');
  if (kind === 'work' && id && OWNER_FIXED.has(id)) throw new Error(`host path: «${id}» is a fixed folder of every owner (${[...OWNER_FIXED].join(' · ')}), not a job id`);
  const out: string[] = [];
  let cut = false;
  for (const s of layout.dirs[kind].split('/')) {
    const v = s === '<owner>' ? owner : s === '<id>' ? id : s;
    if (v === null) { cut = true; continue; }
    if (cut) throw new Error(`host path: ${kind} needs ${layout.dirs[kind].split('/').filter((x) => PLACEHOLDERS.has(x)).join(' and ')} in order (template ${layout.dirs[kind]})`);
    out.push(v);
  }
  if (!layout.dirs[kind].includes('<owner>') && owner) throw new Error(`host path: ${kind} takes no owner (template ${layout.dirs[kind]})`);
  if (!layout.dirs[kind].includes('<id>') && id) throw new Error(`host path: ${kind} takes no id (template ${layout.dirs[kind]})`);
  for (let n = out.length; n > 0; n--) {
    const hit = layout.current[out.slice(0, n).join('/')];
    if (hit) return { kind, owner, id, path: [hit, ...out.slice(n)].join('/'), source: 'current' };
  }
  return { kind, owner, id, path: [layout.root, ...out].join('/'), source: 'layout' };
}

export const hostPath = (kind: HostLayoutKind, opts: HostPathOpts = {}, layout?: HostLayout): string => resolveHostPath(kind, opts, layout).path;

/**
 * A producer's YAML value: a `{host: <kind>, owner?, id?, path?}` reference (the layout decides) — or, for fixtures and
 * overrides, a plain path string used as is.
 */
export function resolveHostRef(v: unknown, at: string, layout?: HostLayout): string {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (!isObj(v) || typeof v.host !== 'string') throw new Error(`${at}: a path string or {host: <kind>} (${HOST_LAYOUT_KINDS.join('|')})`);
  const str = (k: string): string | undefined => {
    if (v[k] === undefined) return undefined;
    if (typeof v[k] !== 'string') throw new Error(`${at}.${k}: a string (got ${Array.isArray(v[k]) ? 'a list' : typeof v[k]})`);
    return v[k] as string;
  };
  const base = resolveHostPath(v.host, { owner: str('owner'), id: str('id') }, layout).path;
  const sub = str('path');
  if (sub === undefined) return base;
  if (!sub.split('/').every((s) => SUB.test(s) && s !== '.' && s !== '..')) throw new Error(`${at}.path: a relative path without ..`);
  return `${base}/${sub}`;
}

/** `~/x` → `<home>/x` (local filesystem use). */
export const hostPathAbsolute = (p: string, home: string = homedir()): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p);
/** `~/x` → `"$HOME/x"` (a remote / pod shell line). */
export const hostPathShell = (p: string): string => (p.startsWith('~/') ? `"$HOME/${p.slice(2)}"` : `"${p}"`);
