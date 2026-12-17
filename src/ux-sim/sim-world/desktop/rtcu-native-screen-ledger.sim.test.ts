import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runScreenLedgerScene } from './rtcu-native-screen-ledger.js';

test('RTCU-NATIVE-SCREEN-LEDGER scene is green and records every edge', async () => {
  const events: string[] = [];
  const result = await runScreenLedgerScene({
    universeRoot: mkdtempSync(join(tmpdir(), 'rtcu-ledger-sim-')),
    recorder: { event: (name: string) => { events.push(name); } } as never,
  });
  expect(result).toEqual({ ok: true });
  expect([...new Set(events)]).toEqual([
    'desktop.computer-use.ledger.row', 'desktop.computer-use.ledger.blocked', 'desktop.computer-use.ledger.sweep',
    'desktop.computer-use.ledger.fail-closed', 'desktop.computer-use.ledger.result-row-failed',
    'desktop.computer-use.ledger.applied-unknown', 'desktop.computer-use.gate', 'desktop.computer-use.tray.stop',
    'desktop.computer-use.ledger.uploads',
  ]);
});
