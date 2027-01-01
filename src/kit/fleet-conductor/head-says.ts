// DONE-READS-ITS-OWN-SCENE. S: a goal of the fleet ends when its commit has a pull request. C: what is left over was known only from a `REST:` line in
// the last words of the body. 12-27~12-30: of 1,560 goals that ended with a pull request about ninety said in their own scene «Partial evidence» or
// «remains unimplemented» and most named no rest; 24 brought no scene of their own. Q: how does the rest get a next body without a person who reads?
// A: HQ has the head in hand when it opens the pull request, so it reads the scenes there. What they call open takes the road of a `REST:` line.
// 세 얼굴: 관측 = event ship-part-by-its-scene / 판단 근거 = the sentence of the scene, quoted / 수복과 인계 = the open conditions as rows and a step of its cell (split-harvest.ts)
import type { GoalContract } from '../goal-contract/index.js';

export interface AskedRow { readonly id: string; readonly claim: string; readonly scene?: string }
export interface Asked { readonly cell: string; readonly rows: readonly AskedRow[]; /** the goal only writes scenes: a red one is an answer */ readonly scenesOnly?: true }
type Git = (args: string[]) => { readonly status: number | null; readonly stdout?: unknown };

const EXPECT = 'src/ux-sim/worlds/expect';
/** What a body writes when its scene covers a part. «not measured» alone is no such word: scenes check that the product says it. */
const PART = /^partial\b|\bpartial (?:proof|evidence|coverage|implementation|repair|predecessor)\b|\bunimplemented\b|\b(?:is|are) not (?:yet )?(?:implemented|connected)\b|\bnot yet (?:proven|proved|implemented|connected|measured)\b|\bremains? (?:to be implemented|unproven|unproved|unfinished|unmeasured|unverified)\b/iu;
const flat = (s: string): string => s.replace(/\s+/gu, ' ').trim();

/** A goal asked by hand may have no contract: then its own words are the one condition. */
export function askedOf(cell: string, contract: GoalContract | null | undefined, words: string): Asked {
  const rows = [...(contract?.core ?? []).map(r => ({ id: r.id, claim: r.claim, proof: r.proof })), ...(contract?.edges ?? []).map(r => ({ id: r.id, claim: r.case, proof: r.proof }))]
    .map(({ id, claim, proof }) => ({ id, claim: flat(claim), ...(proof?.kind === 'sim' && /^[\w.-]+\/[\w.-]+$/u.test(proof.ref) ? { scene: proof.ref } : {}) }));
  return { cell, rows: rows.length ? rows : [{ id: 'C1', claim: flat(words).slice(0, 300) || cell }] };
}

/** The conditions that the scenes of this head leave open, as one `REST:` line · null = none. What a scene calls open itself is «not-done»; a condition
 *  without a scene, or with one that cannot be read, is «not-measured»: nobody knows. Git not answering is an error: HQ asks again before anything is said. */
export function openByItsScenes(git: Git, main: string, head: string, asked: Asked): { readonly open: string | null } | { readonly error: string } {
  const read = (args: string[]): string => { const r = git(args); if (r.status !== 0) throw new Error(`the scenes of the head could not be read: git ${args[0]} exit ${r.status}`); return String(r.stdout ?? ''); };
  type Row = { expect?: unknown; greenSince?: unknown; reason?: unknown };
  const entries = (text: string): Record<string, Row> | null => { try { const e = (JSON.parse(text) as { entries?: unknown }).entries; return e && typeof e === 'object' ? e as Record<string, Row> : null; } catch { return null; } };
  try {
    const base = read(['merge-base', main, head]).trim(), old = new Set(read(['ls-tree', '-r', '--name-only', '-z', base, '--', EXPECT]).split('\0'));
    const files = read(['diff', '--no-renames', '--name-only', '--diff-filter=AM', '-z', base, head, '--', EXPECT]).split('\0').filter(f => f.endsWith('.json'));
    const own = new Map<string, Row>(), broken: string[] = [], refs = new Set(asked.rows.flatMap(r => r.scene ?? []));
    for (const file of files) {
      const now = entries(read(['show', `${head}:${file}`])), before = old.has(file) ? entries(read(['show', `${base}:${file}`])) ?? {} : {};
      if (!now) { broken.push(file); continue; }
      for (const [key, row] of Object.entries(now)) if (row && (!before[key] || refs.has(key) || row.greenSince === asked.cell)) own.set(key, row);
    }
    const open = new Map<string, string>(), name = (rows: readonly AskedRow[], state: 'not-done' | 'not-measured', why: string): void => { for (const r of rows) if (!open.has(r.id)) open.set(r.id, `${r.id}: ${r.claim} (${state}: ${why})`); };
    for (const [key, row] of own) {
      const reason = flat(String(row.reason ?? '')), part = PART.test(reason), red = row.expect !== 'green' && !asked.scenesOnly;
      if (!part && !red) continue;
      const its = asked.rows.filter(r => r.scene === key);
      name(its.length ? its : asked.rows, 'not-done', `its scene ${key} ${part ? `says «${reason.slice(0, 240)}»` : 'is expected to be red'}`);
    }
    if (broken.length) name(asked.rows.filter(r => !r.scene || !own.has(r.scene)), 'not-measured', `not known, ${broken[0]} cannot be read`);
    // The scene a condition asks for may stand on main already or have another name: only a goal that brought no scene at all is asked for it.
    else if (!own.size && !asked.scenesOnly) for (const scene of refs) {
      const stem = scene.split('/')[1]!.replace(/^GOAL-/u, '').replace(/-PROOF$/u, ''), found = git(['grep', '-lF', '-e', stem, head, '--', EXPECT]);
      if (found.status !== 0 && found.status !== 1) throw new Error('the scenes of the head could not be read: git grep');
      if (found.status === 1) name(asked.rows.filter(r => r.scene === scene), 'not-measured', `not known, the head has no scene ${scene}`);
    }
    return { open: open.size ? `REST: REMAINING — ${[...open.values()].join('; ')}` : null };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}
/** What the pull request says above the line. */
export const openWords = (open: string): string => /\(not-done: /u.test(open) ? 'part — not all conditions are proven' : 'not known — no scene of this head measures these conditions';
