import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CANARY_SURFACES, sweepAutofillCanaries } from '../../../browser-shared/autofill-canary-sweep.js';
import { autofillEvidence, simWorldScenarios } from './browser-autofill-canary-sweep.js';
import type { SimWorldScenarioContext } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
test('registered clean scene GREEN and injection edge RED with pinned expectations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'autofill-canary-'));
  try {
    const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/browser-autofill-canary-sweep.json'), 'utf8')).entries;
    const events: unknown[] = [];
    for (const scene of simWorldScenarios) {
      const outcome = await scene.run({ universeRoot: dir,
        recorder: { event: (_: string, data: unknown) => events.push(data) },
      } as unknown as SimWorldScenarioContext);
      const row = expected[`supervisors/${scene.id}`];
      expect(outcome.ok).toBe(row.expect === 'green');
      if (!outcome.ok) expect(outcome.reason).toBe(row.redReason);
    }
    expect(events).toMatchObject([
      { verdict: 'GREEN', scanned: [...CANARY_SURFACES], hits: [], missing: [] },
      { verdict: 'RED', hits: [{ surface: 'motion', item: 1, canary: 0 }] },
    ]);
    expect(JSON.stringify(events)).not.toContain(autofillEvidence().canaries[0]!);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const surface of CANARY_SURFACES) {
  test(`${surface}: every item scanned; leak metadata only; missing evidence fails closed`, () => {
    const evidence = autofillEvidence();
    evidence.surfaces[surface].text.push(evidence.canaries[0]!);
    if (surface === 'motion' || surface === 'recording') evidence.surfaces[surface].totalFrames!++;
    const result = sweepAutofillCanaries(evidence);
    expect(result.verdict).toBe('RED');
    expect(result.hits).toEqual([{ surface, item: evidence.surfaces[surface].text.length - 1, canary: 0 }]);
    expect(JSON.stringify(result)).not.toContain(evidence.canaries[0]!);
    evidence.surfaces[surface].text = [];
    expect(sweepAutofillCanaries(evidence).missing).toEqual([surface]);
  });
}

test('invalid canaries and incomplete decoded frame inventories never pass', () => {
  for (const input of [null, {}, { canaries: [] }, { canaries: [''] }])
    expect(sweepAutofillCanaries(input).verdict).toBe('RED');
  const evidence = autofillEvidence();
  evidence.surfaces.recording.totalFrames = 3;
  evidence.surfaces.motion.totalFrames = undefined;
  expect(sweepAutofillCanaries(evidence).missing).toEqual(['recording', 'motion']);
});

test('real CLI exits nonzero for injected or unreadable evidence without echoing secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'autofill-canary-cli-'));
  const path = join(dir, 'evidence.json');
  const cli = join(root, 'src/browser-shared/autofill-canary-sweep.ts');
  const run = () => Bun.spawnSync([process.execPath, cli, path]);
  try {
    const evidence = autofillEvidence();
    writeFileSync(path, JSON.stringify(evidence));
    expect(run().exitCode).toBe(0);
    evidence.surfaces.chat.text.push(evidence.canaries[0]!);
    writeFileSync(path, JSON.stringify(evidence));
    const leaked = run();
    expect(leaked.exitCode).toBe(1);
    expect(JSON.parse(leaked.stdout.toString()).hits).toHaveLength(1);
    expect(leaked.stdout.toString() + leaked.stderr.toString()).not.toContain(evidence.canaries[0]!);
    writeFileSync(path, evidence.canaries[0]!);
    const malformed = run();
    expect(malformed.exitCode).toBe(1);
    expect(malformed.stderr.toString()).toBe('Autofill canary sweep: evidence unreadable.\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
