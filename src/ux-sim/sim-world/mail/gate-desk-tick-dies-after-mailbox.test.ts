import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './gate-desk-tick-dies-after-mailbox.js';

test('mailbox retry has its own registered scene and green expectation', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/mail/gate-desk-tick-dies-after-mailbox.yaml'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/mail/gate-desk-tick-dies-after-mailbox.json'), 'utf8'));
  expect(simWorldScenarios[0]?.id).toBe('GATE-DESK-MAILBOX-KILL-RETRY');
  expect(pack.scenarios).toEqual([{ id: 'GATE-DESK-MAILBOX-KILL-RETRY', module: 'src/ux-sim/sim-world/mail/gate-desk-tick-dies-after-mailbox.ts' }]);
  expect(expected.entries['mail/GATE-DESK-MAILBOX-KILL-RETRY']?.expect).toBe('green');
});

test('gate desk persists both interrupted reports and retries through the trigger registry', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gate-desk-mailbox-'));
  const events = new Map<string, unknown>();
  const ctx = {
    universeRoot, engine: 'legacy',
    recorder: { event(kind: string, data: unknown) { events.set(kind, data); } },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('desk.interrupted')).toMatchObject({
      signal: 'SIGKILL', errors: ['Gate desk tick incomplete', 'Gate desk tick incomplete'],
    });
    expect(events.get('desk.retry')).toEqual({
      rc: 0, fires: [{ status: 'done', error: null }], level: 'live', actedErrors: 0,
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
