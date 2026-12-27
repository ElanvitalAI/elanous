// REPAIR-PATH-UNIVERSE-REALPATH (0.4.25 P0). On 12-05 HQ's ~/.elanous became a link to the real state folder. Repairs start with the
// real path, the workdir contract compared the two as text, and from 12-20 every repair launch was refused «universe-mismatch».
//   door   the real fleet batch door (runFleetBatch, what a repair launch runs) over real folders and links; only the worker is a fake
//   ticks  the real waiver graph with its owner nodes: two launches a run, none for a PR that merged after the plan
//   again  a head handed on for this refusal gets one more series of launches; one handed on for another reason, or twice, does not
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HANDOFF_MARK, loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import { runFleetBatch, type FleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, elanWorkdirBody, loadElanWorkdirPolicy, resolveElanWorkdirContract, validateElanWorkdirContract,
  type ElanUniverse, type ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';
import { ownerWorld, simPr } from './GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.js';
import { SAMPLES_1212 } from './review-fail-auto-classify.js';

const BATCH: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };

export async function doorScene(root: string) {
  const at = (n: string) => join(root, n);
  for (const d of ['hqstate', 'test', 'repo']) mkdirSync(at(d), { recursive: true });
  symlinkSync(at('hqstate'), at('home-elanous'));   // HQ: ~/.elanous -> the real folder
  symlinkSync(at('hqstate'), at('test-to-hq'));     // a test universe that is really HQ
  symlinkSync(at('nowhere'), at('dangling'));
  symlinkSync(at('loop'), at('loop'));
  const go = async (universe: ElanUniverse, state: string, prod = 'home-elanous') => {
    const policy = loadElanWorkdirPolicy();
    const contract = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'realpath', repo: at('repo'), universe }),
      prodRoot: at(prod), stateRoot: at(state), configDir: at(state), stateDirSource: 'explicit', ...(universe === 'prod' ? { installed: true, installedEln: '/sim/bin/eln', elnArgv: ['/sim/bin/eln'] } : {}) }, policy);
    let spawns = 0;
    const r = await runFleetBatch({ goals: [{ goal: 'repair' }], kind: 'child-harness', policy: BATCH, sleep: async () => {},
      host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 }, workdir: { contract, policy },
      fleet: {
        async spawn() { spawns++; return { ok: true, workerId: 'w1', driver: 'child-harness', selection: null }; },
        async collect(id) { return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'repaired' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } }; },
        async stop() { return { ok: true, detail: 'stopped' }; },
      } });
    const e = r.envelopes[0]!;
    return `${e.state}${e.summary.includes('universe-mismatch') ? ' universe-mismatch' : ''} · started ${spawns}`;
  };
  // links inside an allowed root that lead out of it
  const outside = (change: (c: ElanWorkdirContract) => ElanWorkdirContract, scope: 'run' | 'body') => {
    const policy = loadElanWorkdirPolicy();
    const run = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'realpath', repo: at('repo'), universe: 'test' }),
      prodRoot: at('home-elanous'), stateRoot: at('test'), configDir: at('test'), stateDirSource: 'explicit', worktreeRoot: 'trees' }, policy);
    const v = validateElanWorkdirContract(change(run), { scope, policy });
    return v.ok ? 'ok' : v.reasons.map(r => r.code).join(' ');
  };
  symlinkSync(at('hqstate'), at('test/linked-logs'));
  mkdirSync(at('repo/trees'), { recursive: true });
  symlinkSync(at('hqstate'), at('repo/trees/out'));
  const tree = (id: string) => outside(c => { const b = elanWorkdirBody(c, id); return { ...b, body: { ...b.body!, worktree: at(`repo/trees/${id}`) } }; }, 'body');
  const links = { logsInside: outside(c => c, 'run'), logsLinkToHq: outside(c => ({ ...c, logsRoot: at('test/linked-logs') }), 'run'),
    treeInside: tree('own'), treeLinkOut: tree('out') };
  const refused = 'refused universe-mismatch · started 0'; const ran = 'done · started 1';
  return {
    observed: { hqLink: await go('prod', 'hqstate'), hqLinkAgain: await go('prod', 'hqstate'), hqSpelledAsLink: await go('prod', 'home-elanous'), plainTest: await go('test', 'test'),
      testIsHq: await go('test', 'test-to-hq'), testIsHqAgain: await go('test', 'test-to-hq'), testInRealHq: await go('test', 'hqstate'), prodElsewhere: await go('prod', 'test'),
      missing: await go('prod', 'absent'), dangling: await go('test', 'dangling'), loop: await go('test', 'loop'), prodRootUnreadable: await go('prod', 'hqstate', 'dangling'),
      prodSameSpellingUnreadable: await go('prod', 'dangling', 'dangling'), ...links },
    expected: { hqLink: ran, hqLinkAgain: ran, hqSpelledAsLink: ran, plainTest: ran, testIsHq: refused, testIsHqAgain: refused, testInRealHq: refused, prodElsewhere: refused,
      missing: refused, dangling: refused, loop: refused, prodRootUnreadable: refused,
      prodSameSpellingUnreadable: refused, logsInside: 'ok', logsLinkToHq: 'dir-outside-universe', treeInside: 'ok', treeLinkOut: 'worktree-outside-root' },
  };
}

const CORE = SAMPLES_1212.find(s => s.pr === 45845)!.findings;
const fleetPr = (n: number) => simPr(n, `fleet/sim-${n}`, `fix(sim): repair ${n}`, CORE);
const prOf = (goalsFile: string) => Number(/rro-(\d+)-/u.exec(goalsFile)![1]);

export async function tickScene(root: string) {
  const w = ownerWorld(root, { prs: [46701, 46702, 46703, 46704, 46705].map(fleetPr), landsAfterPlan: [46702] });
  const perTick: number[][] = [];
  let landed = '';
  for (let i = 0; i < 4; i++) {
    const before = w.launches.length;
    const t = await w.tick('green');
    if (i === 0) landed = t.owners?.find(o => o.pr === 46702)?.why ?? '';
    perTick.push(w.launches.slice(before).map(l => prOf(l.goalsFile)));
  }
  return { observed: { perTick, landed }, expected: { perTick: [[46701], [46703, 46704], [46705], []], landed: 'PR is MERGED — nothing launched' } };
}

const refusal = (summary: string) => JSON.stringify({ envelopes: [{ state: 'refused', summary }] });

export async function againScene(root: string) {
  const [universe, other, twice] = [46711, 46712, 46713];
  const prs = [universe!, other!, twice!].map(fleetPr);
  const w = ownerWorld(root, { prs });
  const base = join(root, loadRepairOwnerPolicy().launch.dir);
  const MISMATCH = 'workdir contract refused: universe-mismatch — universe prod but state root is not the operating root';
  const OTHER = 'child-harness spawn: the PR could not be read';
  for (const p of prs) for (let i = 0; i < 6; i++) {
    const dir = join(base, `rro-${p.info.number}-${p.info.head.slice(0, 8)}-2026121401000${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'goals.json'), '[]\n');
    writeFileSync(join(dir, 'batch.log'), refusal(p.info.number === other ? OTHER : MISMATCH));
    if (p.info.number === twice && i > 3) writeFileSync(join(dir, HANDOFF_MARK), 'handed\n');
  }
  const kinds = async () => Object.fromEntries(((await w.tick('green')).owners ?? []).map(o => [o.pr, o.kind]));
  const first = await kinds(); const second = await kinds();
  const launched = w.launches.map(l => prOf(l.goalsFile));
  // the new launch is refused as well: it counts from one, it is not handed on at once
  const newest = readdirSync(base).filter(n => n.startsWith(`rro-${universe}-`)).sort().at(-1)!;
  writeFileSync(join(base, newest, 'batch.log'), refusal(OTHER));
  const third = await kinds();
  // five more refusals and a handoff whose mark cannot be written: the card alone must end it
  for (let i = 0; i < 5; i++) {
    const dir = join(base, `rro-${universe}-${prs[0]!.info.head.slice(0, 8)}-2026121504000${i}`);
    mkdirSync(dir, { recursive: true });
    if (i === 4) symlinkSync(join(dir, 'gone', 'mark'), join(dir, HANDOFF_MARK)); // a link to nowhere: the mark write fails
    writeFileSync(join(dir, 'goals.json'), '[]\n');
    writeFileSync(join(dir, 'batch.log'), refusal(MISMATCH));
  }
  const ended = [(await kinds())[universe!], (await kinds())[universe!], (await kinds())[universe!]];
  return { observed: { first, second, launched, third, ended, launches: w.launches.length }, expected: {
    first: { [universe!]: 'handoff', [other!]: 'handoff', [twice!]: 'assigned' }, second: { [universe!]: 'assign', [other!]: 'assigned', [twice!]: 'assigned' },
    launched: [universe], third: { [universe!]: 'waiting', [other!]: 'assigned', [twice!]: 'assigned' }, ended: ['handoff', 'assigned', 'assigned'], launches: 1 } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-PATH-UNIVERSE-REALPATH',
  title: 'A repair started from HQ runs through the linked state folder, a test universe that is really HQ is refused, and repairs come back two at a time',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-realpath-s${ctx.seed}-`));
    try {
      const wrong: string[] = [];
      for (const [name, scene] of [['door', doorScene], ['ticks', tickScene], ['again', againScene]] as const) {
        const dir = join(root, name); mkdirSync(dir);
        const { observed, expected } = await scene(dir) as { observed: Record<string, unknown>; expected: Record<string, unknown> };
        ctx.recorder.event('repair.realpath', { name, observed });
        for (const k of Object.keys(expected)) if (JSON.stringify(observed[k]) !== JSON.stringify(expected[k])) wrong.push(`${name}.${k}=${JSON.stringify(observed[k])} (want ${JSON.stringify(expected[k])})`);
      }
      return wrong.length ? { ok: false, reason: 'observed ≠ expected', diff: wrong.join(' · ').slice(0, 2000) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
