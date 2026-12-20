import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SMALLFIX-1219-47689-PROOF.js';

const savedPortBase = process.env.ELANOUS_SIMKIT_PORT_BASE;
const savedPortCount = process.env.ELANOUS_SIMKIT_PORT_COUNT;

afterEach(() => {
  if (savedPortBase === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE;
  else process.env.ELANOUS_SIMKIT_PORT_BASE = savedPortBase;
  if (savedPortCount === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT;
  else process.env.ELANOUS_SIMKIT_PORT_COUNT = savedPortCount;
});

test('GOAL-SMALLFIX-1219-47689-PROOF: single owner ATELIER-STUDIO-MCP-IMAGE and stdio image + failure paths pass', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-SMALLFIX-1219-47689-PROOF.yaml'), 'utf8');
  const expected = JSON.parse(
    readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-SMALLFIX-1219-47689-PROOF.json'), 'utf8'),
  ) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-SMALLFIX-1219-47689-PROOF']);

  if (!process.env.ELANOUS_SIMKIT_PORT_BASE) {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    const port = probe.port;
    probe.stop(true);
    process.env.ELANOUS_SIMKIT_PORT_BASE = String(port);
    process.env.ELANOUS_SIMKIT_PORT_COUNT = '1';
  }

  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expected.entries[`supervisors/${scene.id}`]?.expect).toBe('green');
    const events: unknown[] = [];
    const result = await scene.run({
      seed: 1,
      universeRoot: root,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  }
});
