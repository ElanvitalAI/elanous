import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-5614CC9CE4EEC1D73A43-PROOF.js';

const root = resolve(import.meta.dir, '../../../..');

test('signing recovery scene proves the isolated old assertion fails and the real test passes', async () => {
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-5614CC9CE4EEC1D73A43-PROOF.yaml'), 'utf8');
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-5614cc9ce4eec1d73a43-proof.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-FU-MAIN-5614CC9CE4EEC1D73A43-PROOF');
  expect(expectations.entries['supervisors/GOAL-FU-MAIN-5614CC9CE4EEC1D73A43-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'login-session-proof-'));
  const events: string[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (kind: string) => events.push(kind) } } as never)).toEqual({ ok: true });
    expect(events).toEqual(['login-session.recovery']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
