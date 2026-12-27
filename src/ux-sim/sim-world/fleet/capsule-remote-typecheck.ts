// Done-when: on a host that has no room for a type check a capsule only commits, HQ makes the push, and the pregate checks types elsewhere.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, nodePlace, nodePregate, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { checkShipHead, installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { loadChildHarnessEngineSettings } from '../../../worker/child-harness-graph.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

/** A real checkout whose type check always answers «no slot» (or whose ratchet is red): who gets through, the hand-over or a push? */
function handOver(root: string, env: Readonly<Record<string, string>>, ratchet: 'green' | 'red') {
  const cwd = join(root, 'tree'), remote = join(root, 'origin.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(join(cwd, 'scripts'), { recursive: true });
  git('init', '-qb', 'main'); git('init', '-q', '--bare', remote); git('remote', 'add', 'origin', remote);
  git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `console.error('no-free-slot'); process.exit(1);`);
  writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), `process.exit(${ratchet === 'red' ? 1 : 0});`);
  mkdirSync(join(cwd, 'scripts/ratchets')); mkdirSync(join(cwd, 'test'));
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(cwd, f), `import { test } from 'bun:test'; test('ok', () => {});`);
  git('add', '-A'); git('commit', '-qm', 'base'); git('push', '-q', 'origin', 'main');
  const hooks = installCapsulePush(cwd)!;
  writeFileSync(join(cwd, 'change.ts'), 'export const x = 1;'); git('add', '-A'); git('commit', '-qm', 'work');
  const saved = { ...process.env };
  try {
    for (const k of ['ELANOUS_CAPSULE_SHIP', 'ELANOUS_CAPSULE_TYPECHECK']) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    let handed = true;
    try { checkShipHead(cwd, hooks, git('rev-parse', 'HEAD')); } catch { handed = false; }
    return { handed, pushed: spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/own'], { cwd }).status === 0 };
  } finally {
    for (const k of new Set([...Object.keys(env), 'ELANOUS_CAPSULE_SHIP', 'ELANOUS_CAPSULE_TYPECHECK'])) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

/** E1: passed/unmeasured hosts keep shipping & local typecheck regardless of hostname/OS; non-capsule missions on failed-probe hosts do too. */
function checkEdges(root: string, at: Date, p: ReturnType<typeof loadFleetConductorPolicy>, template: string) {
  const results: Record<string, { path: 'capsule' | 'mission'; ships: boolean; typecheckEnv: string | null; checks: boolean; pushes: boolean; batchShip: boolean }> = {};
  for (const [label, host, slot, isMission] of [
    ['mac-passed', 'mac-studio-passed', true, false],
    ['darwin-unmeasured', 'darwin-mac-unmeasured', undefined, false],
    ['mission-failed-probe', 'mac-failed-probe', false, true],
  ] as const) {
    const dir = join(root, label, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = {
      id: label, title: label, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
      at: at.toISOString(), attempts: 0, triedHosts: [], goal: template, files: ['docs/a.md', 'src/ux-sim/part.test.ts'],
      ...(isMission ? { missionAgent: 'codex' } : {}),
    } as unknown as GoalRow;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [label]: goal }, batches: {}, pregates: {} }));
    if (isMission) writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'edge-' + label, paths: { local: { implement: 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
    let placed = null as { path: 'capsule' | 'mission'; ships: boolean; typecheckEnv: string | null; checks: boolean; pushes: boolean } | null;
    const ports = {
      hosts: () => [host],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      typecheckSlot: () => slot,
      githubLogin: () => true,
      accountPin: () => ({ account: null, why: 'synthetic' }),
      mail: () => true,
      missionAvailable: () => ({ door: 'native' as const, why: 'sim' }),
      relayDoor: () => ({ door: 'none' as const, why: 'sim' }),
      missionBrain: () => ({ agent: 'codex', door: 'native' as const, route: null, payer: null, model: null, account: null, pace: null, why: 'sim' }),
      readMission: () => ({ status: 'running' as const, id: 'm-' + label }),
      launchMission: (_h, _b, text) => {
        placed = { path: 'mission', ships: false, typecheckEnv: null, checks: text.includes('ci-typecheck-changed'), pushes: text.includes('git push -u origin') };
        return { ok: true, id: 'm-' + label };
      },
      launch: (_h, _b, goals, env) => {
        const g = goals[0]!;
        placed = { path: 'capsule', ships: env.ELANOUS_CAPSULE_SHIP === 'hq', typecheckEnv: env.ELANOUS_CAPSULE_TYPECHECK ?? null, checks: g.goal.includes('ci-typecheck-changed'), pushes: g.goal.includes('git push -u origin') };
        return { ok: true, detail: 'synthetic' };
      },
    } satisfies Partial<ConductorPorts>;
    const d = { dir, runId: 'edge-' + label, now: at, ports: ports as unknown as ConductorPorts, policy: { ...p, yield: { ...p.yield, subagentShare: 0, explorationShare: 0, forcedCapsule: false } } } as ConductorDeps;
    const out = nodePlace(d);
    const ledger = readLedger(d);
    const batch = Object.values(ledger.batches)[0];
    if (!placed) throw new Error(`edge ${label} was not placed: ${JSON.stringify({ out, goal: ledger.goals[label] })}`);
    results[label] = { ...placed, batchShip: batch?.ship === true };
  }
  return results;
}

/** C1 + U1: installed-Mac capsule on a failed-probe host commits without local tsc, HQ pushes once + opens draft PR without tsc, remote gate checks types, and capsule folder is cleaned up. */
async function checkInstalledMacCapsuleE2E(root: string, at: Date, p: ReturnType<typeof loadFleetConductorPolicy>, template: string) {
  const prevStateRoot = getTestStateRoot();
  const savedEnv = { ...process.env };
  const e2eRoot = join(root, 'e2e');
  const stateRoot = join(e2eRoot, 'state');
  const origin = join(e2eRoot, 'origin.git');
  const seed = join(e2eRoot, 'seed');
  const macRepo = join(e2eRoot, 'mac');
  const hqRepo = join(e2eRoot, 'hq');
  const gateRepo = join(e2eRoot, 'gate');
  const tscLog = join(e2eRoot, 'tsc-calls.log');
  const pushLog = join(e2eRoot, 'origin-pushes.log');
  const ssh = join(e2eRoot, 'ssh');
  const dir = join(e2eRoot, 'fleet-conductor');
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'SimKit', GIT_AUTHOR_EMAIL: 'simkit@example.invalid', GIT_COMMITTER_NAME: 'SimKit', GIT_COMMITTER_EMAIL: 'simkit@example.invalid' };
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', [...args], { cwd, encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  try {
    setTestStateRoot(stateRoot);
    for (const d of [join(seed, 'src'), join(seed, 'scripts/ratchets'), join(seed, 'test'), stateRoot, dir]) mkdirSync(d, { recursive: true });
    git(e2eRoot, ['init', '-q', '--bare', '-b', 'main', origin]);
    git(seed, ['init', '-qb', 'main']);
    git(seed, ['remote', 'add', 'origin', origin]);
    writeFileSync(join(seed, 'src/part.ts'), 'export const part = 1;\n');
    writeFileSync(join(seed, 'scripts/ci-typecheck-changed.ts'),
      `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(tscLog)}, (process.env.SIM_TSC_CALLER ?? 'local') + '\\n');\nif (process.env.SIM_TSC_CALLER !== 'gate') { console.error('no-free-slot'); process.exit(1); }\n`);
    writeFileSync(join(seed, 'scripts/ci-isolation-hardcode-gate.ts'), 'process.exit(0);\n');
    for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(seed, f), `import { test } from 'bun:test'; test('ok', () => {});\n`);
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-qm', 'base']);
    git(seed, ['push', '-q', 'origin', 'main']);
    writeFileSync(join(origin, 'hooks/post-receive'), `#!/bin/sh\nwhile read old new ref; do echo "$new $ref" >> ${JSON.stringify(pushLog)}; done\n`, { mode: 0o755 });
    git(e2eRoot, ['clone', '-q', origin, macRepo]);
    git(e2eRoot, ['clone', '-q', origin, hqRepo]);
    writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd ${JSON.stringify(e2eRoot)} && eval "$1"\n`, { mode: 0o755 });

    const goalId = 'E2E-REMOTE-TSC';
    const goal = {
      id: goalId, title: goalId, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
      at: at.toISOString(), attempts: 0, triedHosts: [], goal: template, files: ['src/part.ts'],
    } as unknown as GoalRow;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches: {}, pregates: {} }));

    let placedEnv: Record<string, string> = {};
    let placedGoalText = '';
    const placePorts = {
      hosts: () => ['mac-installed'],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      typecheckSlot: () => false,
      githubLogin: () => true,
      accountPin: () => ({ account: null, why: 'synthetic' }),
      mail: () => true,
      launch: (_host, _batch, goals, env) => {
        placedEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('ELANOUS_CAPSULE_') && k !== 'ELANOUS_CAPSULE_PROD_DISPATCH'));
        placedGoalText = goals[0]!.goal;
        return { ok: true, detail: 'synthetic' };
      },
    } satisfies Partial<ConductorPorts>;
    const placeDeps = { dir, runId: 'e2e-place', now: at, ports: placePorts as unknown as ConductorPorts, policy: { ...p, yield: { ...p.yield, subagentShare: 0 } } } as ConductorDeps;
    nodePlace(placeDeps);

    for (const k of ['ELANOUS_CAPSULE_SHIP', 'ELANOUS_CAPSULE_TYPECHECK', 'ELANOUS_UNIVERSE_HEAD_SHA']) {
      if (k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && placedEnv[k] !== undefined) process.env[k] = placedEnv[k];
      else delete process.env[k];
    }

    const baseSha = git(macRepo, ['rev-parse', 'HEAD']);
    const fleetPolicy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const baseEngines = loadChildHarnessEngineSettings(workerFleetPolicyPath());
    const driver = createChildHarnessFleetDriver(
      {
        git: (cwd, args) => git(cwd, args),
        rssBytes: () => null,
        prExists: () => false,
        openDraftPr: () => { throw new Error('capsule must not open PR directly'); },
        start: (_argv, cwd) => spawn(process.execPath, ['-e',
          `import { writeFileSync } from 'node:fs'; writeFileSync('src/part.ts', 'export const part = 2;\\n'); console.log(JSON.stringify({ sessionId: 'sim', reply: 'CHILD_HARNESS_END done' }));`,
        ], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }),
      },
      {
        afterDone: null,
        rulesGatePolicy: null,
        salvagePushPolicy: null,
        env: { ...process.env, ...placedEnv },
        engineSettings: { ...baseEngines, engines: { ...baseEngines.engines, graph: 'agent', 'graph-ship': 'agent' }, doneArtifact: { graph: {}, agent: null, runtime: {} } },
      },
    );

    const spawned = await driver.spawn({ owner: 'sim', budget: JSON.stringify({ turns: 1 }), goal: placedGoalText, params: { repo: macRepo, goalId, baseSha } }, fleetPolicy, () => {});
    const worktreePath = driver.folder!(spawned.ref)!;
    const worktreeExistedBeforeCleanup = existsSync(worktreePath);
    const cleanup = await driver.cleanup!(spawned.ref, fleetPolicy);
    const collected = await driver.collect(spawned.ref, fleetPolicy, 'done');
    const summary = collected.result?.summary ?? '';
    const shipMatch = /CAPSULE_SHIP\s+\S+\s+branch=(\S+)\s+head=([a-f0-9]{40})/.exec(summary);
    if (!shipMatch) throw new Error(`capsule did not emit CAPSULE_SHIP: ${summary}`);
    const [, capsuleBranch, capsuleHead] = shipMatch;

    const draftCreates: string[][] = [];
    const gh = ((args: string[]) => {
      if (args[1] === 'create') {
        draftCreates.push(args);
        return { ok: true, stdout: Buffer.from('https://github.example/o/r/pull/42\n'), stderr: Buffer.from('') };
      }
      return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
    }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
    const shipPolicy = { ...p, placement: { ...p.placement, remoteRepo: 'mac' }, ship: { ...p.ship, gitSsh: ssh, labels: [] } };

    let pregateBranch = '';
    const shipPorts = {
      hosts: () => ['mac-installed'],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      typecheckSlot: () => false,
      githubLogin: () => true,
      accountPin: () => ({ account: null, why: 'synthetic' }),
      mail: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: goalId, state: 'done', body: 'child-harness', summary }] }),
      shipToHq: input => {
        pregateBranch = input.branch;
        return liveShipToHq(input, shipPolicy, hqRepo, gh);
      },
    } satisfies Partial<ConductorPorts>;
    const shipDeps = { dir, runId: 'e2e-ship', now: new Date(+at + 60_000), ports: shipPorts as unknown as ConductorPorts, policy: { ...p, yield: { ...p.yield, subagentShare: 0 } } } as ConductorDeps;
    nodeHarvest(shipDeps);
    await nodeShipRound(shipDeps);

    const tscCallsBeforeGate = existsSync(tscLog) ? readFileSync(tscLog, 'utf8').trim().split('\n').filter(Boolean) : [];
    const pushedLines = existsSync(pushLog) ? readFileSync(pushLog, 'utf8').trim().split('\n').filter(Boolean) : [];

    let gatePollRc: number | null = null;
    const gatePorts = {
      hosts: () => ['gate-host'],
      batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      mail: () => true,
      pregateStart: (_pr, _host) => {
        git(e2eRoot, ['clone', '-q', '-b', pregateBranch, origin, gateRepo]);
        const r = spawnSync(process.execPath, ['run', 'scripts/ci-typecheck-changed.ts', '--local'], {
          cwd: gateRepo, encoding: 'utf8', env: { ...process.env, SIM_TSC_CALLER: 'gate' },
        });
        gatePollRc = r.status ?? 1;
        return { ok: true, detail: 'sim' };
      },
      pregatePoll: () => gatePollRc === null ? null : { rc: gatePollRc, lastLine: gatePollRc === 0 ? JSON.stringify({ status: p.pregate.passStatus, head: capsuleHead }) : 'fail' },
    } satisfies Partial<ConductorPorts>;
    const gateDeps = { dir, runId: 'e2e-gate', now: new Date(+at + 120_000), ports: gatePorts as unknown as ConductorPorts, policy: p } as ConductorDeps;
    nodePregate(gateDeps);
    nodePregate({ ...gateDeps, now: new Date(+at + 180_000) });

    const ledgerAfter = readLedger(gateDeps);
    const tscCallsAfterGate = existsSync(tscLog) ? readFileSync(tscLog, 'utf8').trim().split('\n').filter(Boolean) : [];
    return {
      placed: {
        shipEnv: placedEnv.ELANOUS_CAPSULE_SHIP ?? null,
        typecheckEnv: placedEnv.ELANOUS_CAPSULE_TYPECHECK ?? null,
        localTypecheckDropped: !placedGoalText.includes('ci-typecheck-changed'),
        pushStepDropped: !placedGoalText.includes('git push -u origin'),
      },
      capsule: {
        ok: collected.result?.ok === true,
        committedHead: capsuleHead === git(macRepo, ['rev-parse', `refs/heads/${capsuleBranch}`]),
        folderRemoved: worktreeExistedBeforeCleanup && !existsSync(worktreePath) && cleanup.left.length === 0,
        tscCallsBeforeGate: tscCallsBeforeGate.length,
      },
      hq: {
        pushCount: pushedLines.length,
        originHeadMatches: pushedLines[0] === `${capsuleHead} refs/heads/${capsuleBranch}`,
        draftPrCreated: draftCreates.length === 1 && draftCreates[0]!.includes('--draft'),
        goalStatus: ledgerAfter.goals[goalId]?.status ?? null,
      },
      gate: {
        pregateState: ledgerAfter.pregates['42']?.state ?? null,
        tscCallers: tscCallsAfterGate,
      },
    };
  } finally {
    setTestStateRoot(prevStateRoot ?? null);
    for (const k of ['ELANOUS_CAPSULE_SHIP', 'ELANOUS_CAPSULE_TYPECHECK', 'ELANOUS_UNIVERSE_HEAD_SHA']) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REMOTE-TYPECHECK',
  title: 'A host without type-check room commits only; HQ pushes once and a gate host checks types',
  async run(ctx) {
    const at = new Date('2026-12-22T00:00:00.000Z'), p = loadFleetConductorPolicy(), launched: Record<string, { ships: boolean; checks: boolean; pushes: boolean }> = {};
    // The text the conductor writes for a build cell, so a changed template cannot leave the rewrite behind.
    const template = readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8').split('\n').map(l => l.trim())
      .filter(l => /^(?:- Before every push|\d+\. Commit `feat)/.test(l)).join('\n');
    const sent: Record<string, Record<string, string>> = {}, shipped: string[] = [], queued: Record<string, string> = {};
    for (const [host, slot, github] of [['no-room', false, true], ['room', true, true], ['unmeasured', undefined, undefined], ['no-github', true, false]] as const) {
      const dir = join(ctx.universeRoot, host, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const goal = { id: host, title: host, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
        at: at.toISOString(), attempts: 0, triedHosts: [], goal: template, files: ['docs/a.md', 'src/ux-sim/part.test.ts'] } as unknown as GoalRow;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [host]: goal }, batches: {}, pregates: {} }));
      const ports = { hosts: () => [host], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), typecheckSlot: () => slot, githubLogin: () => github,
        accountPin: () => ({ account: null, why: 'synthetic' }), mail: () => true,
        launch: (_host, _batch, goals, env) => { sent[host] = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('ELANOUS_CAPSULE_') && k !== 'ELANOUS_CAPSULE_PROD_DISPATCH')); const g = goals[0]!; launched[host] = { ships: env.ELANOUS_CAPSULE_SHIP === 'hq', checks: g.goal.includes('ci-typecheck-changed'), pushes: g.goal.includes('git push -u origin') }; return { ok: true, detail: 'synthetic' }; },
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: host, state: 'done', body: 'child-harness', summary: `CAPSULE_SHIP ${host} branch=canary/${host} head=${'a'.repeat(40)}` }] }),
        shipToHq: input => { shipped.push(`${input.host}:${input.branch}`); return { ok: true, pr: 7, head: 'b'.repeat(40) }; },
      } satisfies Partial<ConductorPorts>;
      const d = { dir, runId: 'typecheck', now: at, ports: ports as unknown as ConductorPorts, policy: { ...p, yield: { ...p.yield, subagentShare: 0 } } } as ConductorDeps;
      nodePlace(d);
      if (slot === false || github === false) {
        const later = { ...d, now: new Date(+at + 60_000) }; nodeHarvest(later); await nodeShipRound(later);
        const l = readLedger(d); queued[host] = `${l.goals[host]!.status}/${Object.values(l.pregates).map(r => r.pr).join()}`;
      }
    }
    const delivery = { noRoom: handOver(join(ctx.universeRoot, 'd1'), sent['no-room']!, 'green'), noRoomRedRule: handOver(join(ctx.universeRoot, 'd2'), sent['no-room']!, 'red'),
      room: handOver(join(ctx.universeRoot, 'd3'), sent['room']!, 'green') };
    const edges = checkEdges(join(ctx.universeRoot, 'edges'), at, p, template);
    const e2e = await checkInstalledMacCapsuleE2E(ctx.universeRoot, at, p, template);
    const got = { launched, shipped, queued, delivery, edges, e2e };
    const want = { launched: { 'no-room': { ships: true, checks: false, pushes: false }, room: { ships: false, checks: true, pushes: true }, unmeasured: { ships: false, checks: true, pushes: true }, 'no-github': { ships: true, checks: true, pushes: false } },
      shipped: ['no-room:canary/no-room', 'no-github:canary/no-github'], queued: { 'no-room': 'done/7', 'no-github': 'done/7' },
      delivery: { noRoom: { handed: true, pushed: false }, noRoomRedRule: { handed: false, pushed: false }, room: { handed: false, pushed: false } },
      edges: {
        'mac-passed': { path: 'capsule', ships: false, typecheckEnv: null, checks: true, pushes: true, batchShip: false },
        'darwin-unmeasured': { path: 'capsule', ships: false, typecheckEnv: null, checks: true, pushes: true, batchShip: false },
        'mission-failed-probe': { path: 'mission', ships: false, typecheckEnv: null, checks: true, pushes: true, batchShip: false },
      },
      e2e: {
        placed: { shipEnv: 'hq', typecheckEnv: 'pregate', localTypecheckDropped: true, pushStepDropped: true },
        capsule: { ok: true, committedHead: true, folderRemoved: true, tscCallsBeforeGate: 0 },
        hq: { pushCount: 1, originHeadMatches: true, draftPrCreated: true, goalStatus: 'done' },
        gate: { pregateState: 'pass', tscCallers: ['gate'] },
      } };
    ctx.recorder.event('remote-typecheck', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the host without type-check room did not hand its commit to HQ', diff: JSON.stringify({ got, want, template }) };
  },
}];
