import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as original } from './goal-gate-desk-priority-roster-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/goal-gate-desk-priority-roster-proof.ts';
const fixed = `      let report!: ReturnType<typeof liveDispatch>;
      // desk.admission.new_per_tick (#49845) caps launches per host per pass; drain the 6-slot room across passes.
      for (let tick = 0; tick < 6 && observed.length < 6; tick++) {
        report = liveDispatch(root, now + tick, {
          room: lane => lane === 'pregate' ? [{ host, free: 6 }] : [],
          launch: job => { observed.push(Number(job.params.pr) - base); return process.pid; },
        });
      }`;
const old = `      const report = liveDispatch(root, now, {
        room: lane => lane === 'pregate' ? [{ host, free: 6 }] : [],
        launch: job => { observed.push(Number(job.params.pr) - base); return process.pid; },
      });`;

// Isolate the historical scene, while resolving its real imports from this checkout.
function makeTree(dir: string, source: string) {
  const walk = (part: string) => {
    const base = join(root, part);
    mkdirSync(join(dir, part), { recursive: true });
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const path = join(part, entry.name);
      if (path === target) writeFileSync(join(dir, path), source);
      else if (entry.isDirectory() && target.startsWith(path + '/')) walk(path);
      else symlinkSync(join(root, path), join(dir, path), entry.isDirectory() ? 'dir' : 'file');
    }
  };
  walk('src');
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E050327994F3B7627950-PROOF',
  title: 'The priority-roster scene is green on main and the pre-repair dispatch is red',
  async run(ctx) {
    if (ctx.seed !== 1) return simWorldFailure('This reproduction is pinned to recorded seed 1', 'seed');
    const actual = await original[0]!.run({ ...ctx, scenarioId: 'GOAL-GATE-DESK-PRIORITY-ROSTER-PROOF', universeRoot: join(ctx.universeRoot, 'current') });
    if (!actual.ok) return simWorldFailure(`Current scene failed: ${JSON.stringify(actual)}`, 'current-scene');
    const source = readFileSync(join(root, target), 'utf8');
    if (source.split(fixed).length !== 2) return simWorldFailure('Repaired dispatch block does not match the historical repair', 'repair-signature');
    const dir = join(ctx.universeRoot, 'negative');
    makeTree(dir, source.replace(fixed, old));
    const script = join(dir, 'run.ts');
    writeFileSync(script, `import { simWorldScenarios } from './${target}';\nconst result = await simWorldScenarios[0].run({ world: 'supervisors', scenarioId: 'GOAL-GATE-DESK-PRIORITY-ROSTER-PROOF', seed: 1, engine: process.argv[2], universeRoot: process.argv[3], recorder: { event() {} }, random: () => 0, device() { throw Error('unexpected device'); }, readProduct() { throw Error('unexpected product'); } });\nconsole.log(JSON.stringify(result));\n`);
    const child = spawnSync(process.execPath, [script, ctx.engine, join(dir, 'universe')], { cwd: root, encoding: 'utf8', timeout: 120000 });
    if (child.error || child.signal || child.status !== 0) return simWorldFailure(`Negative control failed to run: ${child.error?.message ?? child.signal ?? child.stderr}`, 'negative-infra');
    let result: { ok?: boolean; reason?: string; diff?: string };
    try { result = JSON.parse(child.stdout.trim()); } catch { return simWorldFailure(`Malformed negative result: ${child.stdout}`, 'negative-output'); }
    if (result.ok !== false || result.reason !== 'C1/E1 pregate launch order or remaining backlog') return simWorldFailure(`Unexpected negative result: ${child.stdout}`, 'negative-result');
    let diff: { observed?: number[]; queued?: Record<string, { count?: number }>; firstWait?: { why?: string } };
    try { diff = JSON.parse(result.diff ?? ''); } catch { return simWorldFailure(`Malformed negative diff: ${result.diff}`, 'negative-diff'); }
    if (JSON.stringify(diff.observed) !== '[66,65,64,63]' || diff.queued?.['pregate-light']?.count !== 62 || diff.firstWait?.why !== 'launch tick budget') return simWorldFailure(`Unexpected negative evidence: ${result.diff}`, 'negative-evidence');
    ctx.recorder.event('recovery.priority-roster', { seed: 1, current: 'pass', reverted: 'launch tick budget', observed: diff.observed, queued: 62 });
    return { ok: true };
  },
}];
