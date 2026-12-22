import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bodyPickerScene, cases } from './GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF.js';
import expected from '../../worlds/expect/supervisors/GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF.json';

// Empty picks produce null level/relay at runtime, just as the pinned JSON records.
type Observation = Omit<Awaited<ReturnType<typeof bodyPickerScene>>, 'level' | 'relay'> & {
  level: number | null;
  relay: boolean | null;
};

for (const scene of cases) test(`body picker real fleet.spawn: ${scene}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-picker-'));
  try {
    expect<Observation>(await bodyPickerScene(root, scene)).toEqual(expected.entries[`supervisors/GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF-${scene}`].observed);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
