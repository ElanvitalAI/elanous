import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { changedRules, parseSources } from '../../../../scripts/ratchets/changed-rules.js';
import { join } from 'node:path';
import { runDaemonPortGate } from '../../../../scripts/ci-daemon-port-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-5B711C4E4D-REST-C1',
  title: 'Simulation assertions do not weaken the daemon port gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'daemon-gate');
    const sim = join(root, 'src', 'ux-sim', 'sim-world', 'sample');
    mkdirSync(sim, { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'daemon-port-baseline.txt'), '');
    const scene = join(sim, 'scene.ts');
    const errors: string[] = [];
    const run = () => runDaemonPortGate({ cwd: root, args: [], log: () => {}, error: line => errors.push(line) });
    const port = '314' + '15';
    const syntheticRoot = join(ctx.universeRoot, 'synthetic-gate');
    const syntheticSim = join(syntheticRoot, 'src', 'ux-sim', 'sim-world', 'synthetic');
    mkdirSync(syntheticSim, { recursive: true });
    mkdirSync(join(syntheticRoot, 'scripts'), { recursive: true });
    writeFileSync(join(syntheticRoot, 'scripts', 'daemon-port-baseline.txt'), '');
    writeFileSync(join(syntheticSim, 'assertion.ts'), `assert.deepStrictEqual(actual, { endpoint: 'http://localhost:${port}' });\n`);
    const syntheticLogs: string[] = [];
    const syntheticResult = runDaemonPortGate({ cwd: syntheticRoot, args: [], log: line => syntheticLogs.push(line), error: line => syntheticLogs.push(line) });
    assert.equal(syntheticResult, 0, 'synthetic immutable assertion passes the real gate');
    assert.ok(syntheticLogs.includes('[daemon-port-gate] observed 0 line(s) in 0 file(s).'));
    assert.ok(syntheticLogs.includes('[daemon-port-gate] PASS — no new daemon port literals.'));
    writeFileSync(scene, `assert.equal(actual, 'http://localhost:${port}');\nassert.strictEqual(actual, ${port});\nassert.deepEqual(actual, { ports: [${port}] });\n`);
    assert.equal(run(), 0, 'immutable sim assertion expectations must be accepted');
    writeFileSync(scene, `assert.equal(actual, 'http://localhost:${port}');\nconst port = ${port};\n`);
    assert.equal(run(), 1, 'sim executable literals must still be rejected');
    assert.ok(errors.join('\n').includes(`scene.ts:2: const port = ${port}`));
    writeFileSync(scene, `assert.equal(${port}, 80);\n`);
    assert.equal(run(), 1, 'assertion actual expressions remain checked');
    writeFileSync(scene, `assert.equal(actual, compute(${port}));\n`);
    assert.equal(run(), 1, 'dynamic expected expressions remain checked');
    writeFileSync(scene, 'const safe = true;\n');
    writeFileSync(join(root, 'src', 'live.ts'), `const port = ${port};\n`);
    assert.equal(run(), 1, 'non-test source literals must still be rejected');
    assert.ok(errors.join('\n').includes(`src/live.ts:1: const port = ${port}`));
    writeFileSync(join(root, 'scripts', 'daemon-port-baseline.txt'), '1\tsrc/live.ts\n');
    assert.equal(run(), 0, 'existing per-file baseline remains honored');
    ctx.recorder.event('daemon-port.assertions', { accepted: true, nonTestRejected: true, baselineHonored: true });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-65458-PROOF',
  title: 'The daemon rule review belongs to the work item',
  async run(ctx) {
    const rule = '.rules/20-repo/daemon-endpoint.md';
    const source = 'scripts/ci-daemon-port-gate.ts';
    const review = changedRules.ruleReviewFragmentPath('capsule/9ae98df6-8ce');
    const rules = [{ path: rule, sources: parseSources(readFileSync(rule, 'utf8')) }];
    const changed = new Set([source, review]);
    const hash = `sha256:${createHash('sha256').update(readFileSync(source)).digest('hex')}`;
    const hashes = new Map([[source, hash]]);
    const text = readFileSync(review, 'utf8');
    assert.deepEqual(changedRules.unreviewedRules(rules, changed, review, text, hashes), []);
    assert.deepEqual(changedRules.unreviewedRules(rules, changed, review, '', hashes), [`${review}: ${rule}`]);
    assert.deepEqual(changedRules.unreviewedRules(rules, changed, review, text, new Map([[source, 'sha256:stale']])), [`${review}: ${rule}`]);
    const result = await simWorldScenarios[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    ctx.recorder.event('daemon-port.review', { accepted: true, missingRejected: true, staleRejected: true });
    return { ok: true };
  },
}];
