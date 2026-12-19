// ORGAN-MEMBERS-FROM-LIAISON — the resident members an organ view shows (split out of organ-view.ts so the reader that decides
// WHERE the liaison snapshot is written is one small file a reviewer can read whole).
//
// Members come through the organ parser: `members_from` members are generated from graphs/policies/liaison-map.yaml `up:` (the last
// good snapshot answers when the map cannot be read) · `borrow:` helpers are doors, not members, and are left out. The snapshot is
// written into `snapshotDir` — the organ view passes ITS state root (collectOrganView), so a view over a copied tree (a sim) never
// refreshes the operator's default snapshot.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseOrganSpec } from '../../kit/elan-organ/spec.js';
import { defaultSnapshotDir, repoLiaisonSource } from '../../kit/elan-organ/liaison-members.js';

export interface OrganMemberDecl { readonly role: string; readonly agent: string; readonly label: string }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The resident members of graphs/loop-agents/_organs/<id>/organ.yaml (task members are not ticking things) ⊕ members_fresh_min.
 *  `snapshotDir` = where the liaison snapshot is read and refreshed (the caller's state root) · default = the instance home. */
export function readOrganMembers(repo: string, id: string, snapshotDir: string | null = defaultSnapshotDir()): { members: OrganMemberDecl[]; freshMin: number | null; path: string } {
  const path = join(repo, 'graphs', 'loop-agents', '_organs', id, 'organ.yaml');
  const text = readFileSync(path, 'utf8');
  const { spec } = parseOrganSpec(text, repoLiaisonSource(repo, snapshotDir));
  const j = parse(text) as { members_fresh_min?: unknown; policies?: Record<string, unknown> } | null;
  const members = (spec?.members ?? []).filter(m => m.kind === 'resident' && m.agent && !m.borrowed)
    .map(m => ({ role: m.role, agent: m.agent!, label: m.label ?? m.agent! }));
  const ref = j?.members_fresh_min;
  const fresh = typeof ref === 'string' && ref.startsWith('$policies.') ? num(j?.policies?.[ref.slice('$policies.'.length)]) : num(ref);
  return { members, freshMin: fresh, path };
}
