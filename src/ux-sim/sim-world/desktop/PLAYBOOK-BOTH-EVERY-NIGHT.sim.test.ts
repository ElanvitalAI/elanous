import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PlaybookRunner } from '../../../kit/test-playbooks/runner.js';
import { nightlyPlaybooks } from '../../../kit/test-playbooks/nightly.js';
import { savePlaybookTable } from '../../../kit/test-playbooks/pair-all.js';
import { createPlaybookRoute } from '../../../kit/test-playbooks/door.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PLAYBOOK-BOTH-EVERY-NIGHT.js';
import { changedVerdicts } from '../../../kit/test-playbooks/nightly.js';
import type { PlaybookTable } from '../../../kit/test-playbooks/pair-all.js';

test('changes include unmeasured observations without calling them passing', () => {
  const table = (state: string) => ({ rows: [{ recipe: 'one', windows: { state }, mac: { state: 'ok' } }] }) as PlaybookTable;
  expect(changedVerdicts(table('wrong'), table('not-measured'))).toEqual([{ recipe: 'one', system: 'windows', before: 'wrong', after: 'not-measured' }]);
  expect(changedVerdicts(table('not-measured'), table('ok'))).toEqual([{ recipe: 'one', system: 'windows', before: 'not-measured', after: 'ok' }]);
});

test('an empty recipe catalogue is not a measured nightly table', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-empty-'));
  try {
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1' });
    const options = { runner, night: '2026-12-01', readiness: async () => ({ ready: true as const }), previous: () => null };
    expect(await nightlyPlaybooks({ ...options, finalAttempt: false })).toBeNull();
    const result = await nightlyPlaybooks({ ...options, finalAttempt: true });
    expect(result).toEqual({ night: '2026-12-01', state: 'not-measured', reason: 'No playbook recipes were available.' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the results door exposes the latest not measured night and its reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-door-'));
  try {
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1' });
    const dir = join(runner.stateRoot, 'test-playbooks/nightly');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-03.json'), JSON.stringify({ night: '2026-12-03', state: 'not-measured', reason: 'Windows machine unavailable' }));
    const door = createPlaybookRoute({ runner, authorize: () => true });
    const response = await door(new Request('http://localhost/v1/playbooks/nightly'));
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ night: { night: '2026-12-03', state: 'not-measured', reason: 'Windows machine unavailable' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the results door lists unmeasured cells separately even when the verdict did not change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-partial-'));
  try {
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1' });
    const dir = join(runner.stateRoot, 'test-playbooks/nightly');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-03.json'), JSON.stringify({ night: '2026-12-03', state: 'measured', changes: [], table: { rows: [{ recipe: 'one', windows: { state: 'not-measured', reason: 'driver unavailable' }, mac: { state: 'ok' } }] } }));
    const door = createPlaybookRoute({ runner, authorize: () => true });
    const response = await door(new Request('http://localhost/v1/playbooks/nightly'));
    expect(await response?.json()).toEqual({ night: { night: '2026-12-03', state: 'measured', changes: [], notMeasured: [{ recipe: 'one', system: 'windows', reason: 'driver unavailable' }] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the results door accepts recipes that do not apply to one system', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-applicability-'));
  try {
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1' });
    const dir = join(runner.stateRoot, 'test-playbooks/nightly');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-03.json'), JSON.stringify({ night: '2026-12-03', state: 'measured', changes: [], table: { rows: [{ recipe: 'one', windows: { state: 'not-applicable' }, mac: { state: 'ok' } }] } }));
    const response = await createPlaybookRoute({ runner, authorize: () => true })(new Request('http://localhost/v1/playbooks/nightly'));
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ night: { night: '2026-12-03', state: 'measured', changes: [], notMeasured: [] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('interrupted publication does not reuse another night with identical rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-recovery-'));
  try {
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1' });
    const rows = [{ recipe: 'one', windows: { state: 'ok' }, mac: { state: 'ok' }, verdict: 'ok', seconds: 0, firstDifferentStep: null }];
    const previous = savePlaybookTable(runner, rows);
    const dir = join(runner.stateRoot, 'test-playbooks/nightly');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-12-02.json'), JSON.stringify({ night: '2026-12-02', state: 'publishing', rows, previous, tableId: 'table-11111111-1111-4111-8111-111111111111' }));
    writeFileSync(join(runner.stateRoot, 'test-playbooks/tables/.table-11111111-1111-4111-8111-111111111111.tmp'), 'interrupted write');
    const result = await nightlyPlaybooks({ runner, night: '2026-12-02', finalAttempt: true, readiness: async () => ({ ready: true }), previous: () => previous });
    expect(result?.state).toBe('measured');
    if (result?.state !== 'measured') throw new Error('expected measured');
    expect(result.table.id).toBe('table-11111111-1111-4111-8111-111111111111');
    expect(result.table.id).not.toBe(previous.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('three seeded nights use the nightly entry and retain exactly one result per night', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'playbook-nightly-'));
  try {
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const outcome = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(outcome).toEqual({ ok: true });
      expect(events).toHaveLength(1);
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
