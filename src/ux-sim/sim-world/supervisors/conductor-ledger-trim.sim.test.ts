import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalTextFile } from '../../../kit/fleet-conductor/goal-text-store.js';
import { simWorldScenarios as trim } from './conductor-ledger-trim.js';
import { simWorldScenarios as cut } from './conductor-ledger-trim-cut.js';
import { simWorldScenarios as reopened } from './conductor-ledger-trim-reopened.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const s of [...trim, ...cut, ...reopened]) test(s.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ledger-trim-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('no file that the HQ backup leaves out for its name: goals are called after tokens and secrets', () => {
  const root = join(import.meta.dir, '../../../..'), yaml = (f: string) => Bun.YAML.parse(readFileSync(join(root, 'graphs/policies', f), 'utf8')) as Record<string, never>;
  const { sets } = yaml('hq-backup-chain.yaml') as unknown as { sets: { exclude_globs: string[] } };
  const { entries } = yaml('hq-survival-backup.yaml') as unknown as { entries: { path: string }[] };
  expect(entries.map(e => e.path)).toContain('loop-agents');   // the folder of the ledger and of goal-text
  for (const id of ['x-token-y', 'my-secret-goal', 'credential-watch', 'password.env', 'A/B', 'a.lock']) {
    const name = goalTextFile(id).split('/').at(-1)!;
    expect(sets.exclude_globs.filter(g => new Bun.Glob(g).match(name))).toEqual([]);
  }
  expect(goalTextFile('GOAL-A')).not.toBe(goalTextFile('goal-a'));
});
