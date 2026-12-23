import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from './hq-load-cause-from-measured-cpu.js';

test('HQ-LOAD-CAUSE-FROM-MEASURED-CPU sim scene passes C1, E1, and U1', async () => {
  const pack = parse(readFileSync(new URL('../../worlds/packs/supervisors/hq-load-cause-from-measured-cpu.yaml', import.meta.url), 'utf8')) as {
    world: string;
    scenarios: { id: string }[];
  };
  const expectRow = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/hq-load-cause-from-measured-cpu.json', import.meta.url), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios[0]?.id).toBe(simWorldScenarios[0]!.id);
  expect(expectRow.entries['supervisors/HQ-LOAD-CAUSE-FROM-MEASURED-CPU']?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'hq-load-cause-sim-'));
  const events: { name: string; data: unknown }[] = [];
  try {
    const ctx = {
      universeRoot: root,
      recorder: {
        step: () => {},
        event: (name: string, data: unknown) => events.push({ name, data }),
      },
    };
    const result = await simWorldScenarios[0]!.run(ctx as never);
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.name === 'c1.verified')?.data).toEqual({ key: 'hq-overload:tests-gates', owner: 'GATE-DESK', share: 5.4 });
    expect(events.find(e => e.name === 'e1.verified')?.data).toEqual({ key: 'hq-overload:unobserved', owner: 'GUARDIAN' });
    expect(events.find(e => e.name === 'u1.verified')?.data).toMatchObject({ key: 'hq-overload:unobserved' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
