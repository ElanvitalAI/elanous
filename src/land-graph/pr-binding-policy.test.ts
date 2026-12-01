// The pr-binding policy is a leaf module: entering the pr-binding ↔ judge-butler/cards import cycle from any side must not
// throw «Cannot access 'PR_BINDING_POLICY' before initialization». Each entry runs in a fresh process (module order is global).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PR_BINDING_POLICY as viaBinding } from './pr-binding.js';
import { PR_BINDING_POLICY, loadPrBindingPolicy } from './pr-binding-policy.js';

const repo = resolve(import.meta.dir, '../..');
// judge-butler/cards.ts as the FIRST import still trips a separate cards ↔ done-when cycle («cardsDir» TDZ · same on main) — not this fix.
const ENTRIES = ['src/land-graph/pr-binding.ts', 'src/loops/throughput-controller.ts', 'src/judge-butler/done-when.ts', 'src/land-graph/cell-link.ts'];

for (const entry of ENTRIES) {
  test(`fresh import of ${entry} first does not hit the PR_BINDING_POLICY TDZ`, () => {
    // 출처: #41127 pregate — a cold import of throughput-controller took ~1s on node-b; 60s bounds a loaded host
    const r = spawnSync(process.execPath, ['-e', `await import(${JSON.stringify(`./${entry}`)}); console.log('ok')`], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
    expect(`${r.stderr}`).not.toContain('before initialization');
    expect(r.stdout.trim().split('\n').pop()).toBe('ok');
  });
}

test('pr-binding re-exports the same policy object the leaf loads', () => {
  expect(viaBinding).toBe(PR_BINDING_POLICY);
  expect(loadPrBindingPolicy().bases).toEqual(PR_BINDING_POLICY.bases);
});
