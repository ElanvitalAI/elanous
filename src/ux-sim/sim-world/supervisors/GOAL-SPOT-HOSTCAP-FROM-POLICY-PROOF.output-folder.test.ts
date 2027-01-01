// A run inside a checkout writes to <checkout>/.elanous-test: the scan for server-specific slot counts must not read its own output (seen with #62218).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shippedHostCapProblems } from './GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.js';

test('run output is not read as shipped configuration, every shipped folder still is', () => {
  const root = mkdtempSync(join(tmpdir(), 'hostcap-output-'));
  try {
    const put = (dir: string) => { mkdirSync(join(root, dir), { recursive: true }); writeFileSync(join(root, dir, 'hosts.json'), JSON.stringify({ hostCaps: { 'server-a': 3 } })); };
    for (const dir of ['.elanous-test/res', '.elanous', '.elanous-typecheck', '.elanous-other/x', 'scripts/deploy', 'samples/.elanous']) put(dir);
    const found = shippedHostCapProblems(root).filter(p => p.kind === 'shipped-host-cap-map').map(p => String(p.file).slice(root.length + 1)).sort();
    expect(found).toEqual(['.elanous-typecheck/hosts.json', 'samples/.elanous/hosts.json', 'scripts/deploy/hosts.json']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
