import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatewayInput } from './spot-repair.js';
import { loadFleetConductorPolicy } from './graph-nodes.js';

test('gateway preserves subagent execution kind for fleet goals without changing other jobs', () => {
  const repo = mkdtempSync(join(tmpdir(), 'spot-subagent-gateway-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { stdio: 'pipe' });
  try {
    git('init', '-q');
    git('commit', '--allow-empty', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const goal = { id: 'fixture', goal: 'Inspect fixture', files: ['src/a.ts'] };
    const policy = loadFleetConductorPolicy();
    const subagent = gatewayInput(repo, policy, 'batch', 'spot', 'instance', goal, 'hq:fixture', 'subagent').input;
    const child = gatewayInput(repo, policy, 'batch', 'spot', 'instance', goal, 'hq:fixture', 'child-harness').input;
    expect(subagent.capsule).toBe('subagent');
    expect(child.capsule).toBeUndefined();
    expect(subagent).toEqual({ ...child, capsule: 'subagent' });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
