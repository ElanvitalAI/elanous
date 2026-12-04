// DESKTOP-NEEDS-YOU-JEV: simulate Home reading the real decision API and recording a choice.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger';
import { decide } from '../../../apps/pwa/src/lib/decisions-api';
import { desktopHomeBody } from './desktop-home-route';
import { handleDecisions } from './decisions-route';

test('three real decisions appear, a selection is recorded, and an operational approval stays hidden', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-needs-sim-'));
  try {
    const ledger = new DecisionLedger({ stateDir: root, now: () => new Date('2026-12-03T00:00:00Z'), resolveVersion: () => ({ released: null, dev: '0.4.5', codename: null }) });
    const raise = (title: string, a: string, b: string) => ledger.raise({ title, category: 'scope', scqa: { s: 'A choice is needed.', c: 'There are alternatives.' }, options: [{ key: 'a', label: a, consequence: 'First' }, { key: 'b', label: b, consequence: 'Second' }], recommendation: { option: 'a', why: 'Simpler.' }, raisedBy: { agent: 'UX' } });
    const first = raise('Storage', 'SQLite', 'Postgres');
    raise('Region', 'East', 'West');
    raise('Format', 'HTML', 'PDF');
    const approval = raise('Continue heal run?', 'Approve', 'Decline');
    const fetchResponse = (path: string, init?: RequestInit) => handleDecisions(new Request(`http://localhost${path}`, init), { authorize: () => true, ledger, signer: null });
    const home = async () => desktopHomeBody({ listOpenDecisions: async () => (await (await fetchResponse('/v1/decisions?status=open')).json() as { decisions: [] }).decisions });
    expect((await home()).needsYou.items.map(item => item.title)).toEqual(['Storage', 'Region', 'Format']);
    await decide({ fetchResponse }, first.id, 'b');
    expect(ledger.list({ status: 'decided' }).map(row => [row.title, row.choice])).toEqual([['Storage', 'b']]);
    expect((await home()).needsYou.items.map(item => item.title)).toEqual(['Region', 'Format']);
    expect(ledger.list({ status: 'open' }).some(row => row.id === approval.id)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
