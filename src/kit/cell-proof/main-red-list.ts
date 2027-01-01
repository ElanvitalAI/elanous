// OLD-ROAD-ASKS-MAIN: which scenes the last nightly run of main found red. A cell that has only the receipt of its own pull request is not signed while
// its own scene stands in that list (12-31: two of 27 such greens had a scene that was red on main since the days before).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedPrs } from '../gate-desk/main-suite.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import type { MainRedScene } from '../requirement-judge/sim-evidence.js';
import type { gitAt } from '../../git-fs/smart-run.js';

export interface MainRedList { readonly night: string; readonly main: string; /** as «world/SCENE» */ readonly scenes: ReadonlySet<string>;
  /** pull requests that landed after that night: the list says nothing about their cells */ readonly later: ReadonlySet<number> }
const PACK = /^src\/ux-sim\/worlds\/(?:packs\/([^/]+)\/[^/]+|sim-world-([^/]+))\.yaml > (.+)$/u;
/** `failing` counts the nights since the test failed last: 0 = red in the last night that measured it. null = no night is on record. */
export function readMainRedList(stateRoot: string, git: ReturnType<typeof gitAt>, today: string): MainRedList | null {
  const read = (name: string): string | null => { try { return readFileSync(join(stateRoot, 'gate-desk', name), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
  const known = read('main-suite-known.json'), row = read('main-suite.jsonl')?.split('\n').filter(Boolean).at(-1);
  if (!known || !row) return null;
  const { failing } = JSON.parse(known) as { failing?: Record<string, number> }, { night, main } = JSON.parse(row) as { night: string; main: string }, scenes = new Set<string>();
  for (const [test, away] of Object.entries(failing ?? {})) { const m = away === 0 ? PACK.exec(test) : null; if (m) scenes.add(`${m[1] ?? m[2]}/${m[3]}`); }
  // A repair of a red scene lands after the night that named it, and must not wait for the next one.
  const log = git(['log', '--first-parent', '--format=%s', `${main}..${today}`]);
  if (log.status !== 0) throw new Error(`what landed after the night of ${night} cannot be read`);
  return { night, main, scenes, later: landedPrs(log.stdout) };
}

/** Until 12-31 this cell had no promise, so the door of the board refused every one and nobody saw it. */
export function mainRedCell(id: string, red: Pick<MainRedScene, 'scene' | 'world' | 'verdicts' | 'reasons'>, owner: string, from: string, fromCell: string): ChecklistAddInput {
  const { elanGoalContract } = require('../fleet-conductor/external-goal.js') as typeof import('../fleet-conductor/external-goal.js');
  const ref = `${red.world ?? 'supervisors'}/${red.scene}`, proof = { kind: 'sim' as const, ref, status: 'exists' as const };
  const done = `The scene ${ref} is green on main: the product is repaired, or the scene when it asks for something that is no longer meant.`;
  const contract = elanGoalContract(id, done, { red: `the scene ${ref} is red on main${red.reasons.length ? `: ${red.reasons[0]}` : ''}`, edge: `The repair is taken out and the scene ${ref} is red again`, event: `The scene ${ref} runs on main with five seeds` });
  return { id, title: `main 빨강: 장면 ${red.scene} ${red.verdicts.join('·')} — main 에서도 같은 꼴`, owner, dispatchKind: 'code', priority: 'P1', body: from, doneCriterion: done,
    contract: { ...contract, core: contract.core.map(row => ({ ...row, proof })), edges: contract.edges.map(row => ({ ...row, proof })), universe: contract.universe?.map(row => ({ ...row, proof })) },
    doneProof: { universe: 'sim', command: `eln sim run ${ref} --seeds 5` },
    source: `judge-butler JUDGE-MAIN-RED-NOT-BLOCKING · ${fromCell}`, origin: { by: 'generator', generator: 'judge-main-red', purpose: 'work' } };
}
