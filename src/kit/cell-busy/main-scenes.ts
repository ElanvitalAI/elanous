/**
 * Which proof scenes main already has and expects green. 12-22: ten PRs built a scene that another PR had landed days before, five of them
 * in one hour; names differed in case and folder only, so nothing matched them. The last part of a scene id, in lower case, is the key.
 */
import type { GoalContract } from '../goal-contract/index.js';

const PACKS = 'src/ux-sim/worlds/packs', EXPECT = 'src/ux-sim/worlds/expect';
export const sceneKey = (id: string): string => (id.split('/').at(-1) ?? id).trim().toLowerCase();

/** The scenes main names in a pack and explicitly expects green: key → the id that runs it (`world/ID`, as main spells it).
 *  `git` answers at commit `ref` without a checkout · null = not readable (nothing is held on a blind read). */
export function mainSceneIds(git: (args: string[]) => string | null, ref: string): ReadonlyMap<string, string> | null {
  const ids = git(['grep', '-E', String.raw`^ *- *(\{ *)?id: `, ref, '--', PACKS]), expect = git(['grep', '', ref, '--', EXPECT]);
  if (ids === null || expect === null) return null;
  // one scene = one world and one name: another world's green scene of the same name says nothing about this one
  const packed = new Set([...ids.matchAll(/^[^:\n]+:src\/ux-sim\/worlds\/packs\/([^/\n]+)\/[^:\n]+:.*?\bid: *['"]?([^\s'",}]+)/gmu)].map(m => `${m[1]}/${m[2]}`.toLowerCase()));
  const files = new Map<string, string[]>();
  for (const line of expect.split('\n')) {
    const [, path, text] = /^[^:]+:([^:]+\.json):(.*)$/u.exec(line) ?? [];
    if (path) files.set(path, [...files.get(path) ?? [], text!]);
  }
  const green = new Map<string, string>();
  for (const lines of files.values()) {
    let entries: Record<string, { expect?: unknown } | null>;
    try { entries = (JSON.parse(lines.join('\n')) as { entries?: typeof entries }).entries ?? {}; } catch { continue; } // unread is not green
    for (const [id, row] of Object.entries(entries)) if (row?.expect === 'green') green.set(id.toLowerCase(), id);
  }
  // a pack without its own green is unfinished work (a scene written ahead of its repair is on main and red), also when a namesake is green
  const open = new Set([...packed].filter(id => !green.has(id)).map(sceneKey));
  return new Map([...green].filter(([id]) => packed.has(id) && !open.has(sceneKey(id))).map(([id, spelled]) => [sceneKey(id), spelled]));
}

/** The other name the same proof is written under. A contract says `fleet/CELL`; the pull request that built it often registered
 *  `supervisors/GOAL-CELL-PROOF` (12-22: 18 of the 24 goals that built finished work again differed only in that). */
const otherName = (key: string): string => /^goal-(.+)-proof$/u.exec(key)?.[1] ?? `goal-${key}-proof`;

/** The scenes on main that would prove this cell, when every proof its contract still asks for is there · null = some are missing, or the
 *  contract asks for none (a scene of the cell's name alone says nothing about the work that is left).
 *  `landed` = a pull request the cell names is on main. Only then does a scene under the other name count: without it nothing says that
 *  the scene came from this cell's work, and what is not known is work left. */
export function builtScenes(contract: GoalContract | null | undefined, main: ReadonlyMap<string, string>, landed = false): string[] | null {
  const proofs = contract ? [...contract.core, ...contract.edges, ...(contract.universe ?? [])].map(x => x.proof).filter(p => p.status === 'new') : [];
  const found = proofs.map(p => {
    if (p.kind === 'test') return undefined;
    const key = sceneKey(p.ref);
    return main.get(key) ?? (landed ? main.get(otherName(key)) : undefined);
  });
  return found.length && found.every(id => id !== undefined) ? [...new Set(found as string[])] : null;
}
