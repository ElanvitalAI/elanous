// ORGAN-MEMBERS-FROM-LIAISON (대표 12-19 08:3x «기관 멤버도 liaison-map 에서 생성하게 지금» · «중복된 원장은 제거 · 신호가 엇갈리게
// 만드는 것을 빼라»).
//
// S: an R&R organ (OP · TC) listed its members by hand in organ.yaml while graphs/policies/liaison-map.yaml `up:` said who belongs
//    to whom — 12-09 → 12-19 the OP organ still carried bottleneck-doctor ⊕ run-doctor after liaison-map moved them to TC (12-18).
// C: two ledgers for one fact; every re-org landed in one of them.
// A: an organ.yaml declares `members_from: { liaison: <OWNER>, slots: {…} }` — its resident members are GENERATED here: every
//    liaison-map actor with `up: <OWNER>` and `kind: loop` that runs an agent.yaml (matched by address). The organ.yaml keeps only
//    role slots (which generated member fills a behaviour role — supply · doctor · gauge …; a slot never adds a member), the
//    convener, task members, read-only feeds and `borrow:` (a helper used as a door, not a member — MK/UX borrow DSP · RUN-DOCTOR).
//    A child that convenes an organ named after its own address (TC · MK · UX super Elans) IS that organ — not a member.
//
// 세 얼굴: 관측 = spec.liaison (owner · generated · unfilled slots · source liaison|snapshot|none) in `eln elan organs` · 판단 근거 =
//   liaison-map up / 수복과 인계 = a liaison-map that cannot be read (missing · bad YAML · actors not a non-empty map) keeps the LAST
//   GOOD snapshot (<state>/elan/organs/liaison-members/<OWNER>.json) — never «0 members» (checklist ⑥: read failure → no change).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readAgents } from '../supervisor-index/owners.js';

/** One generated member: the agent id ⊕ its mail address ⊕ the liaison area (the duty text when no slot names one). */
export interface LiaisonChild { readonly agent: string; readonly address: string; readonly duty: string }
export type LiaisonSourceKind = 'liaison' | 'snapshot' | 'none';
/** What the organ parser asks: the children of one owner · null = unknown (no liaison, no snapshot). */
export interface LiaisonSource { childrenOf(owner: string): { readonly children: readonly LiaisonChild[]; readonly source: LiaisonSourceKind } }

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The children of every owner from one liaison-map — null = unreadable (missing · bad YAML · `actors` not a non-empty map). Pure over
 *  its inputs: the liaison text, the agent declarations (id · address) and «does organ <id> exist». */
export function childrenFromLiaison(text: string | null, agents: ReadonlyArray<{ id: string; address: string }>, organExists: (id: string) => boolean): Map<string, LiaisonChild[]> | null {
  if (text === null) return null;
  let doc: unknown;
  try { doc = parseYaml(text); } catch { return null; }
  const actors = isMap(doc) ? doc.actors : null;
  if (!isMap(actors) || !Object.keys(actors).length) return null;
  const byAddress = new Map(agents.map(a => [a.address.toUpperCase(), a]));
  const out = new Map<string, LiaisonChild[]>();
  for (const [address, raw] of Object.entries(actors)) {
    if (!isMap(raw) || raw.kind !== 'loop' || typeof raw.up !== 'string') continue;
    const agent = byAddress.get(address.toUpperCase());
    if (!agent || organExists(address.toLowerCase())) continue; // no body · or it IS its own organ (TC · MK · UX)
    const owner = raw.up.trim().toUpperCase();
    const list = out.get(owner) ?? [];
    list.push({ agent: agent.id, address: address.toUpperCase(), duty: typeof raw.area === 'string' ? raw.area.trim() : address });
    out.set(owner, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.agent.localeCompare(b.agent));
  return out;
}

export const liaisonSnapshotPath = (dir: string, owner: string): string => join(dir, 'elan', 'organs', 'liaison-members', `${owner.toUpperCase()}.json`);

function readSnapshot(dir: string | null, owner: string): LiaisonChild[] | null {
  if (!dir) return null;
  try {
    const j = JSON.parse(readFileSync(liaisonSnapshotPath(dir, owner), 'utf8')) as { children?: unknown };
    return Array.isArray(j.children) ? j.children.filter((c): c is LiaisonChild => isMap(c) && typeof c.agent === 'string' && typeof c.address === 'string' && typeof c.duty === 'string') : null;
  } catch { return null; }
}
function writeSnapshot(dir: string | null, owner: string, children: readonly LiaisonChild[]): void {
  if (!dir) return;
  const p = liaisonSnapshotPath(dir, owner);
  const body = `${JSON.stringify({ schema: 1, owner, children }, null, 1)}\n`;
  try {
    if (existsSync(p) && readFileSync(p, 'utf8') === body) return;
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, body); renameSync(tmp, p);
  } catch { /* a snapshot write failure never blocks loading — the next good read writes it */ }
}

/**
 * The live source for one repo: liaison-map ⊕ agent.yaml files ⊕ the organs directory. A good read refreshes the snapshot; a bad
 * read answers the snapshot (source «snapshot») · neither = no generated member (source «none» — the organ shows it).
 * `snapshotDir` null = no snapshot (unit runs).
 */
/** The file boundary (a port: the scene injects a reader that throws · permission · deleted mid-read · a directory). */
export type LiaisonTextReader = (path: string) => string | null;
const readTextFile: LiaisonTextReader = path => (existsSync(path) ? readFileSync(path, 'utf8') : null);

export function repoLiaisonSource(repo: string, snapshotDir: string | null, readText: LiaisonTextReader = readTextFile): LiaisonSource {
  let cache: Map<string, LiaisonChild[]> | null | undefined;
  const load = (): Map<string, LiaisonChild[]> | null => {
    if (cache !== undefined) return cache;
    // ANY read failure (missing · EACCES · ENOENT race · EISDIR · bad YAML · agent scan) is «unreadable» → the snapshot answers
    try {
      const text = readText(join(repo, 'graphs', 'policies', 'liaison-map.yaml'));
      cache = childrenFromLiaison(text, readAgents(repo), id => existsSync(join(repo, 'graphs', 'loop-agents', '_organs', id, 'organ.yaml')));
    } catch { cache = null; }
    return cache;
  };
  return {
    childrenOf(owner) {
      const all = load();
      if (all) { const children = all.get(owner.toUpperCase()) ?? []; writeSnapshot(snapshotDir, owner, children); return { children, source: 'liaison' }; }
      const snap = readSnapshot(snapshotDir, owner);
      if (snap) process.stderr.write(`organ members: graphs/policies/liaison-map.yaml unreadable — ${owner} keeps its last good snapshot (${snap.length})\n`);
      else process.stderr.write(`organ members: graphs/policies/liaison-map.yaml unreadable and no snapshot — ${owner} has no generated member\n`);
      return snap ? { children: snap, source: 'snapshot' } : { children: [], source: 'none' };
    },
  };
}

/** The default snapshot home: ELANOUS_LIAISON_SNAPSHOT_DIR (an explicit home — scenes pin it to prove a copied tree never writes it)
 *  · else the instance state root · none in unit runs (NODE_ENV=test) so a test never writes the operator's. */
export function defaultSnapshotDir(): string | null {
  const pinned = process.env.ELANOUS_LIAISON_SNAPSHOT_DIR?.trim();
  if (pinned) return pinned;
  if (process.env.NODE_ENV === 'test') return null;
  try { return (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot(); } catch { return null; }
}
