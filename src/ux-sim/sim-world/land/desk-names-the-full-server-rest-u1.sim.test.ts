import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desk-names-the-full-server-rest-u1.js';

test('DESK-NAMES-THE-FULL-SERVER-REST-U1 runs the shipped desk command and full-seat path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desk-names-full-server-rest-u1-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      seed: 1,
      recorder: { event() {} },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);

test('DESK-NAMES-THE-FULL-SERVER-REST-U1 keeps the full host seat refusal scenario', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desk-names-full-server-seat-'));
  try {
    const scenario = simWorldScenarios.find((item) => item.id === 'DESK-NAMES-THE-FULL-SERVER-REST-U1-SEAT');
    expect(scenario).toBeDefined();
    const result = await scenario!.run({
      universeRoot,
      seed: 1,
      recorder: { event() {} },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
