import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B3AA8F63DA6162726770F540-PROOF',
  title: 'Operating value gate preserves unrelated changes',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const policies = join(repo, 'graphs/policies');
    mkdirSync(policies, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q');
    writeFileSync(join(policies, 'ops-values.yaml'), 'version: 1\nwriters: [OP]\nkeys:\n  pool.yaml#hands: { type: int, min: 1, max: 100 }\n');
    const policy = join(policies, 'pool.yaml');
    writeFileSync(policy, 'hands: 30\n');
    const unrelated = join(repo, 'unrelated.txt');
    writeFileSync(unrelated, 'base\n');
    git('add', '.'); git('commit', '-qm', 'base');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const messages: string[] = [];
    const gate = () => runOpsValuesGate({ cwd: repo, base: 'HEAD', prBody: '', log: line => messages.push(line) });
    assert.equal(gate(), 0);
    assert.ok(messages.some(line => line.includes('ok (no registered operating value moved')));
    messages.length = 0;
    writeFileSync(policy, 'hands: 31\n');
    assert.equal(gate(), 1);
    assert.ok(messages.some(line => line.includes('pool.yaml#hands: 30 → 31')));
    assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
    writeFileSync(policy, 'hands: 30\n');
    messages.length = 0;
    assert.equal(gate(), 0);
    assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
    ctx.recorder.event('ops-values.gate', { unchanged: 'pass', moved: 'refused', unrelated: 'intact', restored: 'pass' });
    return { ok: true };
  },
}];
