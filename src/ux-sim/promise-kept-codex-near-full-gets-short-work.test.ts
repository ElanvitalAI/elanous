import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
const id = 'PROMISE-KEPT-CODEX-NEAR-FULL-GETS-SHORT-WORK';

test('near-full Codex promise is registered and green in the supervisors artifacts', () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/promise-kept-codex-near-full-gets-short-work.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-CODEX-NEAR-FULL-GETS-SHORT-WORK.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/promise-kept-codex-near-full-gets-short-work.json', 'utf8')) as { entries: Record<string, { expect?: string }> };
  expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');
});
