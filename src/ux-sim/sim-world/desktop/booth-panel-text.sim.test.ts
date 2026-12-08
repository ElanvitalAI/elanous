import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-panel-text.js';

const root = join(import.meta.dir, '../../../..');
for (const scenario of simWorldScenarios) {
  test(`${scenario.id} runs the real panel-text entry point`, async () => {
    const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-panel-text.yaml'), 'utf8');
    const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-panel-text.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain(`id: ${scenario.id}`);
    expect(expectations.entries[`desktop/${scenario.id}`]?.expect).toBe('green');
    const events: unknown[] = [];
    const outcome = await scenario.run({ universeRoot: root, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    if (!outcome.ok) console.log(outcome.diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  });
}
