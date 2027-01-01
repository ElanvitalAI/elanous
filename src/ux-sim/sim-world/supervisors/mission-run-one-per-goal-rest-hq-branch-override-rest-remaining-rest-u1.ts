// Partial evidence: reproduce the missing cross-server HQ branch guard at the mission CLI.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { hqBranchRefusal, missionEndedAtHq } from '../../../autopilot/mission-run-lock.js';
import { startSpotHarvestMission } from '../../../worker/spot-harvest-mission.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldScenarios as prior } from './mission-run-one-per-goal-rest-hq-branch-override.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE-REST-REMAINING-REST-U1',
  title: 'HQ branch conflicts require a reasoned override',
  async run(ctx) {
    const previous = await prior[0]!.run(ctx);
    if (!previous.ok) return previous;
    const hq = join(ctx.universeRoot, 'hq');
    const dir = join(hq, 'loop-agents', 'fleet-conductor');
    const checkout = join(ctx.universeRoot, 'server-b');
    mkdirSync(checkout, { recursive: true });
    const init = Bun.spawnSync(['git', 'init', '-q', '-b', 'fleet/shared', checkout]);
    if (init.exitCode !== 0) return simWorldFailure('fixture setup failed', new TextDecoder().decode(init.stderr));
    const registration = registerSupervisorMission(dir, loadMissionHarvestPolicy(), {
      missionId: '11111111-1111-4111-8111-111111111111', host: 'server-a', cell: 'CELL-A', version: '0.4.32',
      priority: 'P1', title: 'Other server', branch: 'fleet/shared', checkout: '/server-a/work', base: 'origin/main', seat: 'TC', claim: true,
    }, new Date());
    assert.equal(registration.ok, true, 'HQ accepted the other server registration');
    if (!registration.ok) return simWorldFailure('HQ fixture registration failed');
    const { at: _at, ...other } = registration.line;
    let spotError = '';
    try { await startSpotHarvestMission({ repo: '/no-repository', dir, branch: 'fleet/shared', base: 'origin/main', prompt: 'work', registration: { ...other, host: 'server-b' } }); }
    catch (error) { spotError = String(error); }
    if (spotError !== 'Error: Branch fleet/shared is already registered on server-a') return simWorldFailure(`spot refusal was ${JSON.stringify(spotError)}`, 'spot refusal mismatch');
    assert.equal(hqBranchRefusal(dir, 'fleet/shared', 'server-b', '  '), 'A duplicate override requires a nonblank reason');
    assert.equal(hqBranchRefusal(dir, 'fleet/shared', 'server-b', 'parallel repair'), null);
    const aliasDir = mkdtempSync(join(tmpdir(), 'sim-spot-alias-'));
    const alias = join(aliasDir, 'world');
    symlinkSync(ctx.universeRoot, alias, 'dir');
    try {
    const repo = join(alias, 'spot-source');
    const git = (...args: string[]) => { const result = Bun.spawnSync(['git', ...args]); if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr)); };
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture');
    const prompt = `Repair the branch\n\n## CONTRACT\n\`\`\`yaml\ncontract: goal-contract@1\ngoal: sim-spot-override\nsim: {device: supervisors, status: exists}\ncore:\n  - {id: C1, claim: Repair the branch, security4: none, proof: {kind: sim, ref: supervisors/TEST, status: new}}\nedges:\n  - {id: E1, case: Existing runs remain, expect: pinned, proof: {kind: sim, ref: supervisors/TEST, status: new}}\nuniverse:\n  - {id: U1, universe: test, event: Launch the mission, proof: {kind: sim, ref: supervisors/TEST, status: new}}\n\`\`\``;
    let spotStarts = 0;
    const spotDeps = { stateRoot: () => join(ctx.universeRoot, 'spot-state'), resolveNexusUrl: () => null, startWorker: () => { spotStarts++; return process.pid; } };
    const spotInput = { repo, dir, branch: 'fleet/shared', base: 'main', prompt, registration: { ...other, host: 'server-b' } };
    await assert.rejects(startSpotHarvestMission(spotInput, spotDeps), /already registered on server-a/);
    await assert.rejects(startSpotHarvestMission({ ...spotInput, registration: { ...spotInput.registration, duplicateOverrideReason: '  ' } }, spotDeps), /nonblank reason/);
    assert.equal(spotStarts, 0);
    const started = await startSpotHarvestMission({ ...spotInput, registration: { ...spotInput.registration, duplicateOverrideReason: 'parallel repair' } }, spotDeps);
    assert.match(started.missionId, /^[a-f0-9-]{36}$/);
    assert.equal(spotStarts, 1);
    ctx.recorder.event('spot-harvest-hq-branch', { refusal: true, blankRefused: true, reasonAccepted: true });
    } finally { rmSync(aliasDir, { recursive: true, force: true }); }
    let starts = 0;
    const oldExit = process.exitCode;
    const promptFor = (reason?: string) => `Repair the branch\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify({
      contract: 'goal-contract@1', goal: 'hq-branch-sim', ...(reason === undefined ? {} : { duplicateOverrideReason: reason }),
      sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Repair the branch', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/TEST', status: 'new' } }],
      edges: [{ id: 'E1', case: 'Existing runs remain', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/TEST', status: 'new' } }],
      universe: [{ id: 'U1', universe: 'test', event: 'Launch a mission', proof: { kind: 'sim', ref: 'supervisors/TEST', status: 'new' } }],
    })}\n\`\`\``;
    const run = async (reason?: string) => {
      const program = new Command(); let printed = '';
      registerMissionOutCommand(program, { stateRoot: () => join(ctx.universeRoot, 'server-b-state'), write: text => { printed += text; }, error: () => {},
        hqBranchSnapshot: () => ({ text: readFileSync(join(dir, loadMissionHarvestPolicy().inbox), 'utf8'), host: 'server-b', ended: id => missionEndedAtHq(dir, id) }),
        resolveNexusUrl: () => null, startWorker: () => { starts++; return process.pid; } });
      await program.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--prompt', promptFor(reason), '--workdir', checkout, '--out', join(checkout, 'result'), '--json']);
      return JSON.parse(printed);
    };
    try {
      const duplicate = await run();
      assert.equal(duplicate.refused, true, `duplicate: ${JSON.stringify(duplicate)}`);
      assert.equal(duplicate.reason, 'Branch fleet/shared is already registered on server-a');
      assert.equal(starts, 0);
      const blank = await run('  ');
      assert.equal(blank.refused, true, `blank: ${JSON.stringify(blank)}`);
      assert.equal(blank.reason, 'A duplicate override requires a nonblank reason');
      assert.equal(starts, 0);
      const accepted = await run('parallel repair');
      assert.equal(accepted.status, 'running', `accepted: ${JSON.stringify(accepted)}`);
      assert.equal(starts, 1);
      const oldReason = process.env.ELANOUS_MISSION_BRANCH_OVERRIDE_REASON;
      process.env.ELANOUS_MISSION_BRANCH_OVERRIDE_REASON = 'parallel repair by setting';
      try { assert.equal((await run()).reason?.startsWith('Branch ') ?? false, false, 'the override setting opens the branch check'); }
      finally { if (oldReason === undefined) delete process.env.ELANOUS_MISSION_BRANCH_OVERRIDE_REASON; else process.env.ELANOUS_MISSION_BRANCH_OVERRIDE_REASON = oldReason; }
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: { b1: { id: 'b1', missionId: other.missionId, host: 'server-a', state: 'merged' } } }));
      assert.equal((await run()).reason?.startsWith('Branch ') ?? false, false, 'a finished mission does not hold its branch');
      // It died four hours ago and nobody wrote its end: no batch follows it, so a repair of the same branch may start on another server.
      const inbox = join(dir, loadMissionHarvestPolicy().inbox);
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {} }));
      assert.equal((await run()).reason, 'Branch fleet/shared is already registered on server-a');
      writeFileSync(inbox, readFileSync(inbox, 'utf8').replace(registration.line.at, new Date(Date.now() - 4 * 3_600_000).toISOString()));
      assert.equal((await run()).reason?.startsWith('Branch ') ?? false, false, 'a mission that died without an end record does not hold its branch');
      ctx.recorder.event('cross-server-duplicate', { refused: true, blankRefused: true, reasonAccepted: true });
      return { ok: true };
    } finally { process.exitCode = oldExit ?? 0; }
  },
}];
