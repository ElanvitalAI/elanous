import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const id = 'ELAN-ASK-RUN-2FC23488-6A9F-4270-B014-83024CA4ACA6-REST-OPEN';
const slug = id.toLowerCase();

test('fleet pack loads and runs the price-letter simulation', async () => {
  const pack = parse(readFileSync(`src/ux-sim/worlds/packs/fleet/${slug}.yaml`, 'utf8'));
  const expected = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/fleet/${slug}.json`, 'utf8'));
  expect(pack.world).toBe('fleet');
  expect(pack.scenarios[0].id).toBe(id);
  expect(expected.entries[`fleet/${id}`]).toBeDefined();
  const { simWorldScenarios } = await import(resolve(pack.scenarios[0].module));
  expect(simWorldScenarios[0].id).toBe(id);
  const universeRoot = mkdtempSync(join(tmpdir(), 'price-letter-sim-'));
  try {
    const result = await simWorldScenarios[0].run({ universeRoot, seed: 1, recorder: { event() {} } });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('real subscription comparison and product checker not measured');
    expect(expected.entries[`fleet/${id}`].expect).toBe('red');
    expect(expected.entries[`fleet/${id}`].redReason).toBe(result.reason);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
