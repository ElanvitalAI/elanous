// Real entry point for reach enforcement and HQ-to-empty-host launch propagation.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';
import { parseOpsRegistry } from '../../../kit/ops-values/index.js';
import { assertLaunchPropagation } from '../../../../scripts/ratchets/ops-value-reach-fixture.js';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireLaunchReach, requireOpsReach } from '../../../kit/ops-values/index.js';
import { resetOpsValuesMemo, setOpsValue, withOpsValues } from '../../../kit/ops-values/live.js';
import { LAUNCH_VALUE_KEYS, launchEnv } from '../../../agent-mission/launch-env.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import type { SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'OPS-VALUE-REACH-CHECK', title: 'Operating value reach classification',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'reach-'));
    const fixture = (keys: Record<string, unknown>) => parseOpsRegistry({ version: 1, writers: ['OP'], keys });
    const failure = (keys: Record<string, unknown>, runtime: string[] = []) => {
      try { checkOpsValueReach(fixture(keys), [], [], runtime); return ''; } catch (e) { return String(e); }
    };
    const missingNew = failure({ 'new.yaml#missing': { type: 'int' } });
    const unlisted = failure({ 'new.yaml#unsent': { type: 'int', reach: 'launch' } });
    const hqRuntime = failure({ 'new.yaml#runtime': { type: 'int', reach: 'headquarters' } }, ['new.yaml#runtime']);
    const unknownRuntime = failure({}, ['unknown.yaml#limit']);
    const mixed = fixture({ 'legacy.yaml#value': { type: 'int' }, 'new.yaml#value': { type: 'int', reach: 'launch' } });
    let mixedError = '';
    try { checkOpsValueReach(mixed, ['legacy.yaml#value'], ['new.yaml#value'], ['new.yaml#value']); } catch (e) { mixedError = String(e); }
    let missingBaselineError = '';
    try { checkOpsValueReach(mixed, [], ['new.yaml#value'], ['new.yaml#value']); } catch (e) { missingBaselineError = String(e); }
    assertLaunchPropagation(join(dir, 'propagation'));
    const file = join(dir, 'ops-values.yaml');
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#limit: { type: int, reach: unknown }\n');
    let error = '';
    try { readOpsRegistry(file); } catch (e) { error = String(e); }
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#missing: { type: int }\n');
    let missingError = '';
    try { requireOpsReach(readOpsRegistry(file)); } catch (e) { missingError = String(e); }
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#unsent: { type: int, reach: launch }\n');
    let unsentError = '';
    try { requireLaunchReach(readOpsRegistry(file), LAUNCH_VALUE_KEYS); } catch (e) { unsentError = String(e); }

    // C1 (1) & (2): synthetic registry with all values classified passes; server body reading a headquarters-only value fails naming it.
    writeFileSync(file, [
      'version: 1',
      'writers: [OP]',
      'keys:',
      '  fake.yaml#hq_only: { type: int, min: 1, max: 10, reach: headquarters }',
      '  work-limits.yaml#body_wall_min: { type: int, min: 30, max: 480, reach: launch }',
      '',
    ].join('\n'));
    resetOpsValuesMemo();
    let completeReachError = '';
    try {
      const synReg = readOpsRegistry(file);
      requireOpsReach(synReg);
      requireLaunchReach(synReg, LAUNCH_VALUE_KEYS);
    } catch (e) { completeReachError = String(e); }
    const emptyHostRoot = join(dir, 'empty-host');
    mkdirSync(emptyHostRoot, { recursive: true });
    let hqBodyReadError = '';
    try {
      withOpsValues('fake.yaml', { hq_only: 5 }, {
        registryPath: file,
        stateRoot: emptyHostRoot,
        env: { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' }, requiredKey: 'fake.yaml#hq_only',
      });
    } catch (e) { hqBodyReadError = String(e); }
    resetOpsValuesMemo();

    // C1 (3): every changed launch value in the HQ ledger reaches a body launched on a host with an empty ledger.
    const hqRoot = join(dir, 'hq-state');
    const repoDir = join(dir, 'body-repo');
    mkdirSync(hqRoot, { recursive: true });
    mkdirSync(repoDir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
    git('init');
    git('checkout', '-b', 'OP/reach-u1');
    git('remote', 'add', 'origin', 'https://github.com/joosung80/elanous-agent.git');

    const changedLimits = {
      body_wall_min: 120,
      command_default_sec: 600,
      command_max_sec: 3600,
      command_silent_sec: 300,
      batch_long_percent: 45,
      batch_memory_floor_mb: 2048,
    } as const;
    const setProblems: string[] = [];
    for (const [k, v] of Object.entries(changedLimits)) {
      const res = await setOpsValue({ key: `work-limits.yaml#${k}`, value: String(v), by: 'OP', why: 'reach-u1 synthetic check' }, { stateRoot: hqRoot });
      if (!res.ok) setProblems.push(`set work-limits.yaml#${k} failed: ${res.error}`);
    }
    const pushSet = await setOpsValue({ key: 'mission-push-scope.yaml#enabled', value: 'true', by: 'OP', why: 'reach-u1 synthetic check' }, { stateRoot: hqRoot });
    if (!pushSet.ok) setProblems.push(`set mission-push-scope.yaml#enabled failed: ${pushSet.error}`);

    // The receiver is a different OS process with a separate state root, not a call
    // using the launcher's memoised ledger. Only launcher output crosses the boundary.
    const childCode = `
      import { logWorkLimits } from ${JSON.stringify(pathToFileURL(resolve('src/worker/work-limits.ts')).href)};
      import { launchPushScope } from ${JSON.stringify(pathToFileURL(resolve('src/agent-mission/push-scope.ts')).href)};
      const limits = logWorkLimits('simulated-body');
      const scope = launchPushScope(process.env.ELANOUS_STATE_DIR, process.env.SIM_REPO, 'codex');
      console.log(JSON.stringify({ limits, scope: scope ?? null, pid: process.pid, stateRoot: process.env.ELANOUS_STATE_DIR, stateSource: process.env.ELANOUS_STATE_DIR_SOURCE }));
    `;
    type Received = { limits: Record<string, number>; scope: { branch: string; repo: string } | null; pid: number; stateRoot?: string; stateSource?: string };
    const receive = (sent: NodeJS.ProcessEnv): Received => {
      const result = spawnSync(process.execPath, ['-e', childCode], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 15_000,
        env: { PATH: process.env.PATH, ...sent, HOME: emptyHostRoot, ELANOUS_STATE_DIR: emptyHostRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(emptyHostRoot, sent), SIM_REPO: repoDir },
      });
      if (result.error || result.status !== 0) throw new Error(`body process failed: ${result.error ?? result.stderr}`);
      return JSON.parse(result.stdout.trim()) as Received;
    };
    const hostHadLedger = existsSync(opsLedgerPath(emptyHostRoot));
    const baseline = receive({ NODE_ENV: 'test', ELANOUS_STATE_DIR: hqRoot, ELANOUS_STATE_DIR_SOURCE: 'derived' });
    // This case measures HQ ledger propagation, independently of limits inherited by the test runner.
    const inheritedLimits = process.env.ELANOUS_WORK_LIMITS;
    let shippedEnv: Record<string, string>;
    try {
      delete process.env.ELANOUS_WORK_LIMITS;
      shippedEnv = launchEnv(hqRoot);
    } finally {
      if (inheritedLimits === undefined) delete process.env.ELANOUS_WORK_LIMITS;
      else process.env.ELANOUS_WORK_LIMITS = inheritedLimits;
    }
    const received = receive({ ...shippedEnv, NODE_ENV: 'test', ELANOUS_STATE_DIR: hqRoot, ELANOUS_STATE_DIR_SOURCE: 'derived' });
    const limitMismatches = Object.entries(changedLimits)
      .filter(([k, v]) => baseline.limits[k] === v || received.limits[k] !== v)
      .map(([k]) => `work-limits.yaml#${k}`);
    const receivedScope = received.scope;
    const baselineScope = baseline.scope;

    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#carried: { type: int, reach: launch }\n  fake.yaml#local: { type: bool, reach: headquarters }\n');
    const complete = readOpsRegistry(file);
    let completeError = '';
    try { checkOpsValueReach(complete, [], ['fake.yaml#carried'], ['fake.yaml#carried']); } catch (e) { completeError = String(e); }
    const reg = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    let realReachError = '';
    try { requireOpsReach(reg); } catch (e) { realReachError = String(e); }
    let launchError = '';
    try { requireLaunchReach(reg, LAUNCH_VALUE_KEYS); } catch (e) { launchError = String(e); }
    const keys = ['work-limits.yaml#body_wall_min', 'work-limits.yaml#command_default_sec', 'work-limits.yaml#command_max_sec', 'work-limits.yaml#command_silent_sec', 'work-limits.yaml#batch_long_percent', 'work-limits.yaml#batch_memory_floor_mb', 'mission-push-scope.yaml#enabled', 'fleet-conductor.yaml#foreign_pr.file_cap', 'fleet-conductor.yaml#foreign_pr.extra_files'];
    const missing = keys.filter(key => reg.keys.find(row => row.pattern === key)?.reach !== 'launch');
    const green = reg.keys.filter(row => row.file === 'green-command.yaml');
    const land = reg.keys.filter(row => row.file === 'land-train.yaml');
    const watch = reg.keys.filter(row => row.file === 'director-catch.yaml');
    const wrongHq = [...green, ...land, ...watch].filter(row => row.reach !== 'headquarters').map(row => row.pattern);
    ctx.recorder.event('partial-reach', {
      missing,
      wrongHq,
      invalidNamed: error.includes('fake.yaml#limit'),
      hqBodyNamed: hqBodyReadError.includes('fake.yaml#hq_only'),
      limitMismatches,
      pushScopeArrived: receivedScope?.branch === 'OP/reach-u1' && receivedScope?.repo === 'joosung80/elanous-agent',
    });
    const problems = [
      ...missing.map(key => `missing launch reach: ${key}`),
      ...wrongHq.map(key => `missing headquarters reach: ${key}`),
      ...(green.length !== 49 ? ['green-command.yaml row count changed'] : []),
      ...(land.length !== 40 ? ['land-train.yaml row count changed'] : []),
      ...(watch.length !== 29 ? ['director-catch.yaml row count changed'] : []),
      ...(!error.includes('fake.yaml#limit') ? ['invalid reach was not refused by name'] : []),
      ...(!missingError.includes('fake.yaml#missing') ? ['unclassified value was not refused by name'] : []),
      ...(completeReachError ? [`complete synthetic reach failed: ${completeReachError}`] : []),
      ...(!hqBodyReadError.includes('fake.yaml#hq_only') ? ['server body reading headquarters-only value was not refused by name'] : []),
      ...setProblems,
      ...limitMismatches.map(k => `changed launch value did not reach empty host body: ${k}`),
      ...(receivedScope?.branch !== 'OP/reach-u1' || receivedScope?.repo !== 'joosung80/elanous-agent' ? ['changed mission-push-scope.yaml#enabled did not reach empty host body'] : []),
      ...(baselineScope !== null ? ['empty host without launchEnv unexpectedly enabled mission-push-scope'] : []),
      ...(hostHadLedger || existsSync(opsLedgerPath(emptyHostRoot)) ? ['receiver host ledger was not empty'] : []),
      ...(received.pid === process.pid || baseline.pid === process.pid || received.pid === baseline.pid ? ['receivers did not run in separate processes'] : []),
      ...([baseline, received].some(child => child.stateRoot !== emptyHostRoot || child.stateSource !== 'explicit') ? ['child state root provenance was not carried'] : []),
      ...LAUNCH_VALUE_KEYS.filter(key => !keys.includes(key)).map(key => `launch value has no changed-value scene: ${key}`),
    ];
    if (!missingNew.includes('new.yaml#missing')) problems.push('new unclassified value was not named');
    if (!unlisted.includes('new.yaml#unsent')) problems.push('unlisted launch value was not named');
    if (!hqRuntime.includes('new.yaml#runtime')) problems.push('runtime headquarters value was not named');
    if (!unknownRuntime.includes('unknown.yaml#limit')) problems.push('unregistered runtime value was not named');
    if (!mixedError.includes('legacy.yaml#value')) problems.push('unclassified baseline value was not refused by name');
    if (!missingBaselineError.includes('legacy.yaml#value')) problems.push('unclassified value without baseline was not named');
    if (!resolveAlwaysRatchetTests(process.cwd()).includes('scripts/ratchets/ops-value-reach.test.ts')) problems.push('reach rule test missing from always-ratchets');
    if (complete.keys.length !== 2) problems.push('complete synthetic registry must have two values');
    if (complete.keys.some(row => !row.reach)) problems.push('every synthetic registry value must declare reach');
    if (completeError) problems.push(`complete synthetic registry was refused: ${completeError}`);
    if (realReachError) problems.push(realReachError);
    if (launchError) problems.push(launchError);
    if (!unsentError.includes('fake.yaml#unsent')) problems.push('unlisted launch value was not refused by name');
    assert.deepEqual(problems, [], 'all synthetic reach, diagnostics, propagation, and regular-suite checks pass');
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'GOAL-LAND-REPAIR-62266-PROOF' }];
