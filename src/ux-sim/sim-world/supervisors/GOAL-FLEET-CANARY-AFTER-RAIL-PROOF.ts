import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { harvestCanary } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

// The server and its origin are real git repositories; only transport and external services are simulated.
async function newerServer(root: string, state: 'behind' | 'equal' | 'newer' | 'diverged' | 'missing' = 'newer') {
  mkdirSync(root, { recursive: true });
  let device!: CapsuleDevice;
  await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => { device = d; } });
  const repo = device.seams.policy!.placement.remoteRepo;
  git(device.hq, ['config', 'user.name', 'SimKit']);
  git(device.hq, ['config', 'user.email', 'sim@example.invalid']);
  for (let i = 0; i < 3; i++) {
    writeFileSync(join(device.hq, `landed-${i}.ts`), `export const landed${i} = ${i};\n`);
    git(device.hq, ['add', `landed-${i}.ts`]);
    git(device.hq, ['commit', '-qm', `rail install ${i}`]);
  }
  git(device.hq, ['push', 'origin', 'main']);
  const installed = git(device.hq, ['rev-parse', 'HEAD']).trim();
  git(device.hq, ['fetch', '-q', 'origin']);
  const ref = 'refs/remotes/origin/main';
  if (state === 'equal' || state === 'newer') {
    git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', 'origin', installed]);
    git(repo, ['checkout', '-q', '--detach', installed]);
  }
  if (state === 'newer' || state === 'diverged') {
    writeFileSync(join(repo, 'server-only.ts'), 'export const serverOnly = true;\n');
    git(repo, ['add', 'server-only.ts']);
    git(repo, ['commit', '-qm', 'server main changed']);
  }
  if (state === 'missing') git(repo, ['update-ref', '-d', ref]);
  else if (state !== 'behind') git(repo, ['update-ref', ref, git(repo, ['rev-parse', 'HEAD']).trim()]);
  const newer = state === 'missing' ? '(missing)' : git(repo, ['rev-parse', ref]).trim();
  if (state === 'behind') {
    const distance = git(device.hq, ['rev-list', '--count', `${newer}..${installed}`]).trim();
    if (distance !== '3') throw Error(`server expected three commits behind, observed ${distance}`);
  }
  const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
  const request = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
  const open = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
  if (!open.ok) throw Error(open.reason);
  if (!closeRequest(io, { ...request, id: open.id }, { rc: 0, target: installed })) throw Error('verified install was not recorded');
  await harvestCanary(root, open.id, {
    sleep: async () => {},
    facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: [{
      host: device.host, preemptible: false, source: 'ledger', roles: ['hand'],
      readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
      hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 24, load1: 1, loadAt: new Date().toISOString(), note: null,
    }] } as never,
    incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
    device: () => ({ repo: device.hq, seams: device.seams, gh: args => args[1] === 'create' ? 'https://sim.invalid/pull/1' : '' }),
  });
  const db = canaryLedger(root);
  let reason: string | undefined, goal = '';
  try {
    const result = db.query<{ row: string; goal: string }, []>("SELECT goal, row FROM results WHERE goal LIKE 'implement-%'").get();
    reason = result ? JSON.parse(result.row).reason : undefined;
    goal = result?.goal ?? '';
  } finally { db.close(); }
  let files: string[] = [];
  try { files = git(device.hq, ['diff', '--name-only', installed, device.seams.policy!.ship.fetchRefPrefix + goal]).trim().split('\n').filter(Boolean); } catch { /* no worker result */ }
  return { main: git(repo, ['rev-parse', ref]).trim(), newer, canary: reason ?? 'missing', files };
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', title: 'Verified rail installs gate board placement through remote fleet canaries',
  async run(ctx) {
    const runs = new Map<string, Promise<Awaited<ReturnType<typeof newerServer>>>>();
    const body = (state: 'behind' | 'equal' | 'newer' | 'diverged' | 'missing') => () => {
      let run = runs.get(state);
      if (!run) { run = newerServer(join(ctx.universeRoot, `body-${state}`), state); runs.set(state, run); }
      return run;
    };
    const cases = [
      // Diverged main: product gap, expected an own-file canary, observed ship/push-refused and no result files.
      ...(['behind', 'equal', 'newer', 'missing'] as const).map(state => ({
        part: `C1.1 body judged on its own files (${state})`, event: body(state),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: { canary: 'ok', files: ['.fleet-canary/probe.txt'] }, observed: { canary: r.canary, files: r.files } }),
      })),
      { part: 'E1.1 retain newer main', event: body('newer'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: r.newer, observed: r.main }) },
      { part: 'U1.1 judge the real canary on its own files', event: body('behind'),
        expect: (r: Awaited<ReturnType<typeof newerServer>>) => ({ expected: { canary: 'ok', files: ['.fleet-canary/probe.txt'] }, observed: { canary: r.canary, files: r.files } }) },
    ];
    const failures: string[] = [];
    for (const row of cases) {
      try {
        const { expected, observed } = row.expect(await row.event());
        if (JSON.stringify(expected) !== JSON.stringify(observed))
          failures.push(`${row.part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${row.part}: expected completed product execution, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
      }
    }
    for (const mode of ['spot','wrong','open','fault','short'] as const) {
      try { ctx.recorder.event(mode,{ rows: await canaryScene(join(ctx.universeRoot,mode),mode) }); }
      catch (error) { failures.push(`${mode}: expected existing scene to pass, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`); }
    }
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
