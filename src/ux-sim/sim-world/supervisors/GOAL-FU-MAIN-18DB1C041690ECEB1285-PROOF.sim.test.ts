import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF.js';

const repo = resolve(import.meta.dir, '../../../..');
test('version recovery proof exercises the real test and reproduces the named failure', async () => {
  const target = readFileSync(join(repo, 'src/version/cli-reads-its-own-version.test.ts'), 'utf8');
  expect(target).not.toContain("describe.skipIf(process.platform === 'win32')");
  expect(target).toContain("process.platform === 'win32' ? 'junction' : 'dir'");
  const pack = readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-18db1c041690eceb1285-proof.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-18db1c041690eceb1285-proof.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF');
  expect(expected.entries['supervisors/GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'version-proof-'));
  const events: { name: string; status: number | null; output: string }[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_: string, data: typeof events[number]) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.map(event => [event.name, event.status])).toEqual([['fixed', 0], ['mutant', 1]]);
    expect(events[0]!.output).toContain('3 pass');
    expect(events[1]!.output).toContain('(fail) CLI-READS-ITS-OWN-VERSION > a root outside the installed versions stays');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
