// The landing door over a real board and a real repository: every pull request here brings one scene file and no product line.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath, type OpenPrRecord } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { systemDoor, trainPolicyReader } from '../../../land-graph/train/live.js';
import { proofStands } from '../../../land-graph/train/proof-facts.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';

const SRC = join(import.meta.dir, '../../..'), VERSION = '0.4.5';
const follows = (id: string): string => `The scene ${id} is green on main again, follows what the product does today, and sees at least everything it saw before`;
const proof = { kind: 'sim', ref: 'land/PROOF-ONLY-SAYS-SO', status: 'exists' };
const contract = (...claims: string[]) => ({ contract: 'goal-contract@1', sim: { device: 'land', status: 'exists' }, core: claims.map((claim, i) => ({ id: `C${i + 1}`, claim, security4: 'none', proof })),
  edges: [{ id: 'E1', case: 'The line the scene watches is taken out', expect: 'fixed', proof }], universe: [{ id: 'U1', universe: 'test', event: 'land/PROOF-ONLY-SAYS-SO: run on a server on the main of today', proof }] });
const split = (...files: string[]): string => `Split files: ${JSON.stringify(files)}\nDo only this part.`;
/** pull request → the cells it names · what the door must say */
const CELLS = {
  'SPLIT-PROOF': { done: 'The alert closes when a result arrives', body: split('src/ux-sim/sim-world/mail/a.ts', 'src/mail/a.test.ts') },
  'SPLIT-PRODUCT': { done: 'The alert closes when a result arrives', body: split('src/ux-sim/sim-world/mail/a.ts', 'src/mail/a.ts') },
  'SCENES-FOLLOW': { done: follows('land/PROOF-ONLY-SAYS-SO'), body: '# 2 scenes follow the product again', more: follows('land/PROOF-ONLY-UNREAD') },
  'SCENE-AND-REPAIR': { done: follows('land/PROOF-ONLY-SAYS-SO'), body: '', more: 'The product sends the letter once' },
  'PRODUCT-CELL': { done: 'The letter is sent once', body: 'The scene of this cell is green on main again when the product is repaired.' },
} as const;
const PRS: readonly { pr: number; names: readonly (keyof typeof CELLS)[]; owes: keyof typeof CELLS | null }[] = [
  { pr: 61001, names: ['SPLIT-PROOF'], owes: null }, { pr: 61002, names: ['SPLIT-PRODUCT'], owes: 'SPLIT-PRODUCT' },
  { pr: 61003, names: ['SCENES-FOLLOW'], owes: null }, { pr: 61004, names: ['SCENE-AND-REPAIR'], owes: 'SCENE-AND-REPAIR' },
  { pr: 61005, names: ['PRODUCT-CELL'], owes: 'PRODUCT-CELL' }, { pr: 61006, names: ['SPLIT-PROOF', 'PRODUCT-CELL'], owes: 'PRODUCT-CELL' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROOF-GOAL-MEETS-NO-PRODUCT-CHECK', title: 'A goal that may bring only scenes lands with its scenes; a product goal without a product line is still sent back',
  run: async ({ universeRoot, recorder }) => {
    const w = await world(universeRoot, '100', Object.fromEntries(PRS.map(({ pr }) => [pr, `src/ux-sim/sim-world/mail/s${pr}.ts`])));
    const { stateRoot, repo } = w.paths;
    const add = Object.entries(CELLS).map(([id, c]) => ({ id, title: id, owner: 'TC', doneCriterion: c.done, body: c.body, contract: contract(c.done, ...('more' in c ? [c.more] : [])) }));
    const setup = Bun.spawnSync([process.execPath, '-e', `import { setElanousConfigDir } from ${JSON.stringify(join(SRC, 'elanous-config-dir.ts'))}; import { addItem } from ${JSON.stringify(join(SRC, 'release-loop/checklist.ts'))};
setElanousConfigDir(${JSON.stringify(stateRoot)}); for (const item of ${JSON.stringify(add)}) addItem(${JSON.stringify(VERSION)}, item);`], { env: process.env });
    if (setup.exitCode !== 0) return { ok: false, diff: JSON.stringify(setup.stderr.toString().slice(-900)) };
    const slug = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null, open = snapshotPath(stateRoot, { slug, cwd: repo });
    const records = PRS.map(({ pr, names }) => ({ number: pr, headRefOid: w.heads.get(pr)!, headRefName: `fleet/${pr}`, title: names[0]!, body: names.map(n => `칸: ${n}`).join('\n'), files: [] }) as unknown as OpenPrRecord);
    mkdirSync(dirname(open), { recursive: true }); writeFileSync(open, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: records }));
    const store = OpsValueStore.open(stateRoot)!;
    try { store.set('land-train.yaml#proof_only.on', 1, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); }
    const policy = trainPolicyReader(stateRoot)(), paths = { ...w.paths, release: () => VERSION };
    const door = PRS.map(({ pr }) => systemDoor(paths, { pr, head: w.heads.get(pr)! }, policy).proof?.cell ?? null);
    // a head that was set aside before is let go by the same words
    const aside = proofStands(stateRoot, records.map(record => ({ pr: record.number, record })), { ...policy.proofOnly!, kinds: policy.systemLands!.kinds });
    const seen = { door, stillAside: PRS.filter(({ pr }) => aside.has(pr)).map(({ pr }) => pr) };
    recorder.event('door', seen);
    const want = { door: PRS.map(p => p.owes), stillAside: PRS.filter(p => p.owes).map(p => p.pr) };
    return { ok: JSON.stringify(seen) === JSON.stringify(want), diff: JSON.stringify(seen) };
  },
}];
