// ARTIFACTS-LEDGER (0.4.5 P0) — every produced artifact, registered once and folded on read. Event-sourced: the ledger is
// an append-only file of `artifact.registered` lines (<instance root>/artifacts/ledger.jsonl); the shelf, `eln artifacts
// list` and GET /v1/artifacts are all the same fold (foldArtifacts). Lines come from organ-event@1 artifact.produced (the
// organ event store registers them as it appends) or from a direct registration (POST /v1/artifacts).
//
// Identity and versions (deterministic):
//   same organ ⊕ same artifact id          → one record; a new url = a new version · the same url = the record updated
//   artifact.supersedes = <earlier id>     → the next version of that chain
//   artifact.version ≥ 2 (no supersedes)   → the next version of the latest earlier chain of the same organ · dept · kind

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { OrganArtifactRef } from './organ-event.js';
import type { PreviewKind, WorkCanvasPolicy } from './work-policy.js';

export interface ArtifactRegistration {
  readonly v: 1;
  readonly type: 'artifact.registered';
  readonly at: string;
  readonly organ: string | null;
  readonly gen: number | null;
  readonly project: string | null;
  readonly node: string | null;
  readonly dept: string | null;
  /** Who made it (an Elan name, an agent, a person). */
  readonly owner: string | null;
  readonly color: string | null;
  readonly artifact: OrganArtifactRef;
  /** The file on this host (absolute) when the artifact is a local file; null for a web link. */
  readonly file: string | null;
}

export interface ArtifactVersion { readonly id: string; readonly ref: string; readonly version: number; readonly title: string; readonly at: string }

export interface ArtifactView {
  /** Stable shelf id (organ ⊕ artifact id, hashed): GET /v1/artifacts/<id>/file. */
  readonly id: string;
  readonly ref: string;
  readonly organ: string | null;
  readonly project: string | null;
  readonly node: string | null;
  readonly dept: string | null;
  readonly owner: string | null;
  readonly color: string | null;
  readonly kind: string;
  readonly icon: string;
  readonly title: string;
  readonly sub: string | null;
  readonly ext: string | null;
  readonly preview: PreviewKind | null;
  readonly url: string | null;
  readonly thumb: string | null;
  readonly hasFile: boolean;
  /** The file on this host (absolute) — the desktop's Reveal in Finder / Open with default app (DESKTOP-WORK-RIGHT-TAB).
   *  Every reader of the shelf holds the owner credential (work-canvas-api authorize). Null for a web link. */
  readonly path: string | null;
  readonly at: string;
  readonly firstAt: string;
  readonly version: number;
  /** Older versions of this artifact, oldest first (empty for a first version). */
  readonly chain: readonly ArtifactVersion[];
  readonly showcase: boolean;
}

export const artifactKey = (organ: string | null, id: string): string =>
  createHash('sha256').update(`${organ ?? ''}\u0000${id}`).digest('hex').slice(0, 16);

const isWebUrl = (u: string): boolean => /^https?:\/\//i.test(u);

/** The local file of an artifact: its url (or id) under the organ's root, never outside it. */
export function artifactFile(root: string | null, ref: OrganArtifactRef): string | null {
  const target = ref.url ?? ref.id;
  if (!target || isWebUrl(target)) return null;
  if (isAbsolute(target)) return root ? (insideDir(root, target) ? resolve(target) : null) : null;
  if (!root) return null;
  const abs = resolve(root, target);
  return insideDir(root, abs) ? abs : null;
}

export function insideDir(root: string, abs: string): boolean {
  const rel = relative(resolve(root), resolve(abs));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..'));
}

export function previewKindOf(ext: string | null, policy: WorkCanvasPolicy): PreviewKind | null {
  if (!ext) return null;
  for (const [kind, exts] of Object.entries(policy.artifacts.preview) as [PreviewKind, readonly string[]][]) if (exts.includes(ext)) return kind;
  return null;
}

const extOf = (s: string | undefined): string | null => {
  if (!s) return null;
  const clean = s.split(/[?#]/, 1)[0] ?? '';
  const e = extname(clean).replace(/^\./, '').toLowerCase();
  return e || null;
};

interface Chain { key: string; regs: ArtifactRegistration[]; versions: ArtifactVersion[]; showcase: boolean }

export function foldArtifacts(lines: readonly ArtifactRegistration[], policy: WorkCanvasPolicy): ArtifactView[] {
  const byKey = new Map<string, Chain>();
  /** artifact key → the chain it belongs to (a revision joins its predecessor's chain). */
  const chainOf = new Map<string, Chain>();
  const order: Chain[] = [];
  for (const reg of lines) {
    const key = artifactKey(reg.organ, reg.artifact.id);
    const ref = reg.artifact;
    const showcase = (reg as unknown as { showcase?: boolean }).showcase === true;
    const existing = chainOf.get(key);
    if (existing) {
      const last = existing.regs[existing.regs.length - 1]!;
      const sameFile = (last.artifact.url ?? last.artifact.id) === (ref.url ?? ref.id) && last.artifact.id === ref.id;
      if (sameFile) existing.regs[existing.regs.length - 1] = { ...reg, artifact: { ...last.artifact, ...ref } };
      else existing.regs.push(reg);
      existing.showcase ||= showcase;
      continue;
    }
    let parent: Chain | undefined;
    if (ref.supersedes) parent = chainOf.get(artifactKey(reg.organ, ref.supersedes));
    else if (typeof ref.version === 'number' && ref.version >= 2) {
      for (let i = order.length - 1; i >= 0; i--) {
        const c = order[i]!;
        const head = c.regs[c.regs.length - 1]!;
        if (head.organ === reg.organ && head.dept === reg.dept && (head.artifact.kind ?? '') === (ref.kind ?? '')) { parent = c; break; }
      }
    }
    if (parent) { parent.regs.push(reg); parent.showcase ||= showcase; chainOf.set(key, parent); continue; }
    const chain: Chain = { key, regs: [reg], versions: [], showcase };
    byKey.set(key, chain);
    chainOf.set(key, chain);
    order.push(chain);
  }

  const views = order.map((chain): ArtifactView => {
    const head = chain.regs[chain.regs.length - 1]!;
    const ref = head.artifact;
    const kind = ref.kind ?? 'file';
    const ext = extOf(ref.url ?? ref.id);
    const version = chain.regs.length;
    return {
      id: artifactKey(head.organ, ref.id),
      ref: ref.id,
      organ: head.organ,
      project: head.project,
      node: head.node,
      dept: head.dept,
      owner: head.owner,
      color: head.color,
      kind,
      icon: policy.artifacts.icons[kind] ?? 'file',
      title: ref.title ?? ref.id,
      sub: ref.sub ?? null,
      ext,
      preview: previewKindOf(ext, policy),
      url: ref.url && isWebUrl(ref.url) ? ref.url : null,
      thumb: ref.thumb ?? null,
      hasFile: head.file !== null,
      path: head.file,
      at: head.at,
      firstAt: chain.regs[0]!.at,
      version,
      chain: chain.regs.slice(0, -1).map((r, i) => ({ id: artifactKey(r.organ, r.artifact.id), ref: r.artifact.id, version: i + 1, title: r.artifact.title ?? r.artifact.id, at: r.at })),
      showcase: chain.showcase,
    };
  });
  // Newest first.
  return views.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Every registration line of the ledger, oldest first (a torn last line is skipped). */
export function readLedger(file: string): ArtifactRegistration[] {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out: ArtifactRegistration[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const reg = JSON.parse(line) as ArtifactRegistration;
      if (reg?.type === 'artifact.registered' && reg.artifact && typeof reg.artifact.id === 'string') out.push(reg);
    } catch { /* a torn line */ }
  }
  return out;
}

export interface ArtifactsLedger {
  readonly file: string;
  register(regs: readonly ArtifactRegistration[]): void;
  /** The folded shelf, filtered. */
  list(filter?: { project?: string; organ?: string }): ArtifactView[];
  /** One artifact (any version id in its chain) and the file to serve for it. */
  find(id: string): { view: ArtifactView; file: string | null } | null;
}

export function createArtifactsLedger(dir: string, policy: WorkCanvasPolicy): ArtifactsLedger {
  const file = join(dir, 'ledger.jsonl');
  // The fold is cached by the file's size: a read after no new line costs one stat.
  let cache: { size: number; regs: ArtifactRegistration[]; views: ArtifactView[] } | null = null;
  const load = () => {
    let size = 0;
    try { size = statSync(file).size; } catch { size = 0; }
    if (!cache || cache.size !== size) {
      const regs = readLedger(file);
      cache = { size, regs, views: foldArtifacts(regs, policy) };
    }
    return cache;
  };
  return {
    file,
    register(regs) {
      if (!regs.length) return;
      if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, regs.map((r) => `${JSON.stringify(r)}\n`).join(''), 'utf8');
    },
    list(filter = {}) {
      const views = load().views.filter((v) => (!filter.project || v.project === filter.project) && (!filter.organ || v.organ === filter.organ));
      return views.slice(0, policy.artifacts.listMax);
    },
    find(id) {
      const { regs, views } = load();
      const view = views.find((v) => v.id === id || v.chain.some((c) => c.id === id));
      if (!view) return null;
      // The asked version's own file (an older version keeps its own file).
      const reg = [...regs].reverse().find((r) => artifactKey(r.organ, r.artifact.id) === id) ?? null;
      return { view, file: reg?.file ?? null };
    },
  };
}
