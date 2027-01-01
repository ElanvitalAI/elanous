// READY-GH-OR-HARVEST (12-22): new spots and half of the fixed workers come up without a GitHub login. The mission bundle refused them, and
// a mission that did start there tried to push and stranded its commit. A login or the measured HQ harvest path opens the pad, and without
// a login HQ publishes. Driven through the real nodePlace and nodeHarvest.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { liveShipToHq, nodeExecution, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const CASES = { login: ['gh_auth'], harvest: ['hq_harvest'], neither: [] } as const;

export async function harvestScene(root: string, name: keyof typeof CASES, measured = true) {
  const now = Date.now(), host = crypto.randomUUID(), id = 'HARVEST-CELL';
  const login = measured ? name === 'login' : undefined;
  const base = missionFact(host, now, false);
  const readiness = { ...base.readiness!, passed: [...base.readiness!.passed!.filter(x => x !== 'gh_auth'), ...CASES[name]] };
  const fact = { ...base, readiness, capability: healMeasurements(readiness, null) };
  const prompts: string[] = [], shipped: string[] = [];
  const work = join(root, name + String(login)), seed = join(work, 'seed'), origin = join(work, 'origin.git'), hq = join(work, 'hq'), spot = join(work, 'spot');
  mkdirSync(seed, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (name === 'harvest' && measured) {
  git(seed, 'init', '-q', '-b', 'main'); writeFileSync(join(seed, 'work.txt'), 'base\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'base');
  git(work, 'init', '-q', '--bare', '-b', 'main', origin); git(seed, 'remote', 'add', 'origin', origin); git(seed, 'push', '-q', 'origin', 'main');
  git(work, 'clone', '-q', origin, hq); git(work, 'clone', '-q', origin, spot);
  }
  const hop = join(work, 'ssh'); writeFileSync(hop, '#!/bin/sh\nfor arg do last=$arg; done\nexec sh -c "$last"\n', { mode: 0o700 });
  let done = false, summary = '', localHead = '', beforeShip = '', created = 0;
  const gh = ((args: readonly string[]) => {
    if (args[1] === 'create') {
      const branch = args[args.indexOf('--head') + 1];
      const pushed = git(origin, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
      if (pushed !== localHead || !localHead) return { ok: false, stdout: Buffer.from(''), stderr: Buffer.from(`PR expected pushed ${localHead}, observed ${pushed}`) };
      created++; return { ok: true, stdout: Buffer.from('https://example.invalid/pull/7'), stderr: Buffer.from('') };
    }
    return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const c = rig(join(root, name + String(login), 'loop-agents', 'fleet-conductor'), id, () => name === 'harvest', {
    hosts: () => [host],
    githubLogin: () => login,
    missionAvailable: () => missionPad(fact, false, null, now),
    launchMission: (_host, _batch, text) => { prompts.push(text); return { ok: true, id: crypto.randomUUID() }; },
    readMission: () => done ? { status: 'done', id: 'synthetic', summary } : { status: 'running', id: 'synthetic' },
    shipToHq: input => { shipped.push(`${input.host === host}:${input.branch}`); const policy = c.d(new Date(now)).policy; return liveShipToHq(input, { ...policy, placement: { ...policy.placement, remoteRepo: spot }, ship: { ...policy.ship, gitSsh: hop } }, hq, gh); },
  });
  const d = c.d(new Date(now));
  nodeExecution(d);
  nodePlace(d);
  if (prompts.length && prompts[0]!.includes('CAPSULE_SHIP ' + id)) {
    // The model is the boundary: it does the requested work on the worker, and reports its actual branch.
    git(spot, 'checkout', '-q', '-b', 'fleet/own'); writeFileSync(join(spot, 'work.txt'), 'mission\n');
    git(spot, 'add', '.'); git(spot, 'commit', '-qm', 'mission');
    localHead = git(spot, 'rev-parse', 'HEAD');
    beforeShip = git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/fleet/own');
    summary = `Committed.\nCAPSULE_SHIP ${id} branch=${git(spot, 'branch', '--show-current')}`;
  } else summary = 'Committed.';
  done = true;
  nodeHarvest(c.d(new Date(now + 60_000))); await nodeShipRound(c.d(new Date(now + 60_000)));
  if (name === 'harvest' && measured) {
    const observed = { localHead, beforeShip, remoteHead: git(origin, 'for-each-ref', '--format=%(objectname)', 'refs/heads/fleet/own'), created };
    const expected = { localHead, beforeShip: '', remoteHead: localHead, created: 1 };
    if (!localHead || JSON.stringify(observed) !== JSON.stringify(expected)) throw new Error(`HQ publication expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`);
  }
  return { door: missionPad(fact, false, null, now).door, missions: prompts.length,
    commitOnly: prompts.map(t => t.includes('CAPSULE_SHIP ' + id) && !t.includes('git push -u')), shipped, pr: readLedger(d).goals[id]!.pr ?? null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-READY-GH-OR-HARVEST-PROOF',
  title: 'A mission host needs a GitHub login or the HQ harvest path; without a login HQ publishes the commit',
  async run(ctx) {
    const got = { login: await harvestScene(ctx.universeRoot, 'login'), harvest: await harvestScene(ctx.universeRoot, 'harvest'),
      unmeasured: await harvestScene(ctx.universeRoot, 'login', false), neither: await harvestScene(ctx.universeRoot, 'neither') };
    const own = { door: 'native', missions: 1, commitOnly: [false], shipped: [], pr: null };
    const want = { login: own, harvest: { door: 'native', missions: 1, commitOnly: [true], shipped: ['true:fleet/own'], pr: 7 }, unmeasured: own,
      neither: { door: 'none', missions: 0, commitOnly: [], shipped: [], pr: null } };
    ctx.recorder.event('ready-gh-or-harvest', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a host without a GitHub login did not hand its mission commit to HQ', diff: JSON.stringify({ got, want }) };
  },
}];
