import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDrLadderPolicy } from './dr-ladder.js';

test('an unverified sole offline name holder is reported as cannot tell without a card', async () => {
  const root = resolve(import.meta.dir, '../..');
  const home = mkdtempSync(join(tmpdir(), 'dr-name-'));
  const source = readFileSync(join(root, 'src/ux-sim/sim-world/supervisors/goal-dr-trigger-liveness-daily-proof.ts'), 'utf8')
    .replace("'../../../hq/dr-failover-door.js'", JSON.stringify(join(root, 'src/hq/dr-failover-door.ts')))
    .replace("'../../../hq/dr-ladder.js'", JSON.stringify(join(root, 'src/hq/dr-ladder.ts')))
    .replace('function world(home:', 'export function world(home:');
  const module = join(home, 'fixture.ts'); writeFileSync(module, source);
  const { world } = await import(pathToFileURL(module).href);
  const target = loadDrLadderPolicy().promotion.cloudTarget;
  const w = world(home, { tailnetPeers: [target], json: true });
  const rc = await w.run();
  const report = JSON.parse(readFileSync(join(w.dr, 'liveness.jsonl'), 'utf8'));
  const ring = report.rings.find((r: { id: string }) => r.id === 'tailnet-name');
  expect(ring.text.includes('cannot tell') && rc === 0 && w.receipts.length === 0,
    `unknown holder expected cannot tell, rc=0, cards=0; observed text=${ring.text}, rc=${rc}, cards=${w.receipts.length}`).toBe(true);
  const free = world(join(home, 'free'), { tailnetPeers: [], json: true });
  const freeRc = await free.run();
  const freeReport = JSON.parse(readFileSync(join(free.dr, 'liveness.jsonl'), 'utf8'));
  const freeRing = freeReport.rings.find((r: { id: string }) => r.id === 'tailnet-name');
  expect(freeRc === 0 && freeRing.state === 'ok' && free.receipts.length === 0,
    `free target expected rc=0, ok and no card; observed rc=${freeRc}, state=${freeRing.state}, cards=${free.receipts.length}`).toBe(true);
});

test('two offline name holders remain contention and produce a card', async () => {
  const root = resolve(import.meta.dir, '../..');
  const home = mkdtempSync(join(tmpdir(), 'dr-name-contention-'));
  const source = readFileSync(join(root, 'src/ux-sim/sim-world/supervisors/goal-dr-trigger-liveness-daily-proof.ts'), 'utf8')
    .replace("'../../../hq/dr-failover-door.js'", JSON.stringify(join(root, 'src/hq/dr-failover-door.ts')))
    .replace("'../../../hq/dr-ladder.js'", JSON.stringify(join(root, 'src/hq/dr-ladder.ts')))
    .replace('function world(home:', 'export function world(home:');
  const module = join(home, 'fixture.ts'); writeFileSync(module, source);
  const { world } = await import(pathToFileURL(module).href);
  const target = loadDrLadderPolicy().promotion.cloudTarget;
  const w = world(home, { tailnetPeers: [target, `${target}-1`], json: true });
  const rc = await w.run();
  const report = JSON.parse(readFileSync(join(w.dr, 'liveness.jsonl'), 'utf8'));
  const ring = report.rings.find((r: { id: string }) => r.id === 'tailnet-name');
  expect(ring.state === 'broken' && ring.text.includes('name contention') && rc === 1 && w.receipts.length === 1,
    `two holders expected contention, rc=1 and one card; observed state=${ring.state}, text=${ring.text}, rc=${rc}, cards=${w.receipts.length}`).toBe(true);
});
