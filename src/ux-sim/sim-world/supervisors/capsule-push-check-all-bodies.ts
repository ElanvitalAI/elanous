import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { loadFleetConductorPolicy, missionPushCheckScript, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-PUSH-CHECK-ALL-BODIES',
  title: 'Harvest rechecks child harness pushes',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), remote = join(ctx.universeRoot, 'remote.git');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(repo, 'init', '-q', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, '--git-dir=' + remote, 'fetch', '-q', repo, 'refs/heads/main:refs/heads/main');
    git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
    const hook = join(repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/bin/sh\necho refused >&2\nexit 1\n'); chmodSync(hook, 0o755);
    const script = `set -eu\ngit worktree add -q -b own inner HEAD\ngit -C inner -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m bypass\ngit --git-dir=${JSON.stringify(remote)} fetch -q "$PWD/inner" HEAD:refs/heads/own\necho '{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42"}'`;
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 20, defaultRuntime: 'graph', runtimes: { graph: ['sh', '-c', script, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: ref => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null,
      env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: 'sim' },
    });
    const started = await driver.spawn({ goal: 'change', owner: 'test', params: { repo } }, policy, () => {});
    await driver.cleanup!(started.ref, policy);
    const result = (await driver.collect(started.ref, policy, 'done')).result;
    ctx.recorder.event('child-harness-result', { result });
    if (result?.ok !== false || !result.summary.includes('push check skipped by the body on own')) return simWorldFailure('child harness bypass was not refused', JSON.stringify(result));
    const pad = join(ctx.universeRoot, 'pad'), ledgerDir = join(ctx.universeRoot, 'conductor');
    mkdirSync(pad, { recursive: true }); mkdirSync(ledgerDir, { recursive: true });
    git(pad, 'init', '-q', '-b', 'main');
    git(pad, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(pad, 'remote', 'add', 'origin', remote);
    const prior = join(pad, '.git', 'hooks', 'pre-push');
    writeFileSync(prior, '#!/bin/sh\necho mission-refused >&2\nexit 1\n'); chmodSync(prior, 0o755);
    const hookDir = installCapsulePush(pad);
    if (!hookDir) return simWorldFailure('mission hook installation failed');
    git(pad, 'checkout', '-q', '-b', 'mission');
    git(pad, 'commit', '-q', '--allow-empty', '-m', 'mission bypass');
    const head = git(pad, 'rev-parse', 'HEAD').trim();
    const runCheck = (sha: string, branch = 'mission') => spawnSync('sh', ['-c', missionPushCheckScript(pad, branch, sha)], { encoding: 'utf8', timeout: 30000 }).status;
    writeFileSync(join(hookDir, 'passed'), `${'0'.repeat(40)}\n`);
    if (runCheck(head) !== 23) return simWorldFailure('a different commit passage record was accepted');
    writeFileSync(join(hookDir, 'passed'), `${head}\n`);
    if (runCheck(head) !== 0) return simWorldFailure('matching passage record was not accepted');
    if (runCheck('0'.repeat(40)) !== 24) return simWorldFailure('moved mission head was accepted');
    if (runCheck(head, 'main') !== 24) return simWorldFailure('moved mission branch was accepted');
    rmSync(join(hookDir, 'passed'));
    renameSync(join(hookDir, 'check.ts'), join(hookDir, 'check.missing'));
    const missing = runCheck(head);
    renameSync(join(hookDir, 'check.missing'), join(hookDir, 'check.ts'));
    if (missing !== 24) return simWorldFailure('missing push check did not remain unread', String(missing));
    git(pad, '--git-dir=' + remote, 'fetch', '-q', pad, 'HEAD:refs/heads/mission');
    const missionHarvest = loadMissionHarvestPolicy(), now = new Date('2026-12-28T12:00:00Z');
    const entries = [
      { missionId: '33333333-aaaa-4bbb-8ccc-000000000003', cell: 'MISSION-UNREAD' },
      { missionId: '11111111-aaaa-4bbb-8ccc-000000000001', cell: 'MISSION-BYPASS-PR' },
      { missionId: '22222222-aaaa-4bbb-8ccc-000000000002', cell: 'MISSION-BYPASS-BRANCH' },
    ];
    for (const entry of entries) {
      const registered = registerSupervisorMission(ledgerDir, missionHarvest, { ...entry, host: 'pad-1', version: '0.4.31', priority: 'P0', title: entry.cell, branch: 'mission', checkout: entry.cell === 'MISSION-UNREAD' ? 'unread' : 'pad', base: 'main', seat: 'OP', claim: false }, now);
      if (!registered.ok) return simWorldFailure(`mission registration failed: ${JSON.stringify(registered)}`);
    }
    const state = { checks: 0, unavailable: true };
    const ports = {
      hosts: () => ['pad-1'],
      readMission: (_host: string, _batch: string, id: string) => ({ status: 'done', summary: id === entries[1]!.missionId ? `CHILD_RESULT MISSION-BYPASS-PR pr=42 head=${head}` : 'completed' }),
      prView: () => ({ state: 'OPEN', branch: 'mission', head }),
      missionBranch: () => ({ ahead: 1, head }),
      missionInMain: () => ({ landed: false, missing: 1 }),
      missionPushCheck: (_host: string, checkout: string, branch: string, sha: string) => {
        state.checks++;
        if (checkout === 'unread') return state.unavailable ? { ok: false, refused: false, detail: 'read timed out' } : { ok: true };
        const r = spawnSync('sh', ['-c', missionPushCheckScript(checkout === 'pad' ? pad : checkout, branch, sha)], { encoding: 'utf8', timeout: 30000 });
        return r.status === 0 ? { ok: true } : { ok: false, refused: r.status === 23, detail: r.stderr || String(r.error || `exit ${r.status}`) };
      },
    } as unknown as ConductorPorts;
    const deps = { dir: ledgerDir, now, runId: 'mission-check', policy: loadFleetConductorPolicy(), missionHarvest, ports };
    nodeHarvest(deps);
    const ledger = readLedger(deps);
    const events = readFileSync(join(ledgerDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    ctx.recorder.event('mission-harvest', { checks: state.checks, statuses: entries.map(e => ledger.goals[e.cell]?.status) });
    if (result?.ok !== false || ledger.goals['MISSION-BYPASS-PR']?.status !== 'card' || ledger.goals['MISSION-BYPASS-BRANCH']?.status !== 'card') return simWorldFailure('child and mission refusals must not be successful');
    if (state.checks !== 3) return simWorldFailure('mission push check did not continue after unread', String(state.checks));
    if (ledger.goals['MISSION-UNREAD']?.status === 'done' || !events.some(e => e.kind === 'mission-push-check-unread' && e.cell === 'MISSION-UNREAD')) return simWorldFailure('unread mission was counted as done');
    if (ledger.goals['MISSION-BYPASS-PR']?.status !== 'card' || !events.some(e => e.kind === 'mission-push-check-refused' && e.cell === 'MISSION-BYPASS-PR')) return simWorldFailure('mission direct PR bypass was not refused', JSON.stringify(ledger.goals['MISSION-BYPASS-PR']));
    if (ledger.goals['MISSION-BYPASS-BRANCH']?.status !== 'card' || !events.some(e => e.kind === 'mission-push-check-refused' && e.cell === 'MISSION-BYPASS-BRANCH')) return simWorldFailure('mission branch bypass was not refused', JSON.stringify(ledger.goals['MISSION-BYPASS-BRANCH']));
    if (Object.keys(ledger.pregates).length !== 0) return simWorldFailure('refused mission was queued for pregate');
    state.unavailable = false;
    nodeHarvest({ ...deps, runId: 'mission-retry' });
    const retried = readLedger(deps);
    const retriedChecks = Number(state.checks);
    if (retriedChecks !== 4 || retried.goals['MISSION-UNREAD']?.status !== 'ship') return simWorldFailure('unread mission did not resume after recovery', JSON.stringify({ checks: retriedChecks, goal: retried.goals['MISSION-UNREAD'] }));
    return { ok: true };
  },
}];
