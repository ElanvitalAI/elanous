import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentKind } from '../../../kit/incident/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './INCIDENT-FLOOD-NEVER-MUTES-NEW-KIND.js';

test('a new kind of fault opens under its own name while the detector is over its limit', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'flood-kind-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('a kind is the first word of the key without numbers, dates and ids', () => {
  expect(['rail-failed:2026-12-20T01', 'absent:cond-land@fde54c', 'guardian-spot-slots-2026-12-22', 'loops.sidecar-stale-install'].map(incidentKind))
    .toEqual(['rail-failed', 'absent', 'guardian-spot-slots-#-#-#', 'loops.sidecar-stale-install']);
});
