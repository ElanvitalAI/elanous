import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { registerRnrCommands } from '../cli/rnr-cli.js';
import { ensureTriggerHealth, loadTriggerHealthPolicy, resolveTriggerHealthConsulted, syncTriggerHealth, TRIGGER_HEALTH_DOMAIN } from '../loops/trigger-memo.js';
import { triggerHealthKpi } from './overview-owner.js';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchesOverviewOwner, normalizeOverviewOwner } from './overview-owner.js';
import { collectOverview, ownerRows } from './overview-collect.js';
import type { TaskCard } from '../task-agent/task-hand.js';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../kit/liaison/index.js';

test('TRIGGER-HEALTH-OWNER: trigger health has the required accountable and responsible actors', () => {
  const domain = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!.rnr.domains.get('트리거 건강');
  expect(domain?.A).toEqual(['GUARDIAN']);
  expect(domain?.R).toEqual(['RUN-DOCTOR']);
  expect(domain?.I).toContain('OP');
});

test('TRIGGER-HEALTH-OWNER: C is the TRIGGER-OWNER party, parsed, shown by eln rnr show, and resolved to the episode owner', async () => {
  const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
  expect(map.rnr.domains.get(TRIGGER_HEALTH_DOMAIN)?.C).toEqual(['TRIGGER-OWNER']);
  expect(map.rnr.groups.has('TRIGGER-OWNER')).toBe(true);
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerRnrCommands(program, { log: line => lines.push(line), error: line => lines.push(`ERR ${line}`), setExit: () => {}, load: () => map });
  await program.parseAsync(['node', 'eln', 'rnr', 'show', TRIGGER_HEALTH_DOMAIN]);
  expect(lines).toContain('C(협의) TRIGGER-OWNER');
  expect(resolveTriggerHealthConsulted(map.rnr.domains.get(TRIGGER_HEALTH_DOMAIN)!.C, 'SCENE-OWNER')).toEqual(['SCENE-OWNER']);
  expect(resolveTriggerHealthConsulted(null, 'SCENE-OWNER')).toEqual(['SCENE-OWNER']);
});

test('trigger health completion is false when open exceptions exceed the limit even without closed samples', () => {
  const db = new Database(':memory:');
  try {
    ensureTriggerHealth(db);
    const insert = db.query(`INSERT INTO graph_trigger_health (graph_id, owner, first_at, cause, action, deadline_at)
      VALUES (?, 'OWNER', '2026-12-12T00:00:00.000Z', 'unknown', 'repair', '2026-12-12T02:00:00.000Z')`);
    insert.run('a'); insert.run('b');
    expect(triggerHealthKpi(db, new Date('2026-12-12T01:00:00Z')).completion).toBeNull();
    insert.run('c');
    expect(triggerHealthKpi(db, new Date('2026-12-12T01:00:00Z'))).toMatchObject({ exceptions: 3, medianCloseMinutes: null, completion: false });
  } finally { db.close(); }
});

test('recovery followed by another exception produces separate health episodes', () => {
  const db = new Database(':memory:');
  try {
    ensureTriggerHealth(db);
    db.exec('CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT, updated_at TEXT, error TEXT)');
    const insert = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?, ?)');
    insert.run('x', '2026-12-12T00:00:00Z', 'exception', '2026-12-12T00:00:00Z', 'first');
    syncTriggerHealth(db, 'x', 'OWNER', new Date('2026-12-12T00:00:00Z'), loadTriggerHealthPolicy());
    insert.run('x', '2026-12-12T01:00:00Z', 'done', '2026-12-12T01:00:00Z', null);
    insert.run('x', '2026-12-12T02:00:00Z', 'exception', '2026-12-12T02:00:00Z', 'second');
    syncTriggerHealth(db, 'x', 'OWNER', new Date('2026-12-12T02:00:00Z'), loadTriggerHealthPolicy());
    expect(db.query('SELECT first_at, closed_at, cause FROM graph_trigger_health ORDER BY id').all()).toEqual([
      { first_at: '2026-12-12T00:00:00Z', closed_at: '2026-12-12T01:00:00Z', cause: 'first' },
      { first_at: '2026-12-12T02:00:00Z', closed_at: null, cause: 'second' },
    ]);
  } finally { db.close(); }
});

test('reprocessing a new exception at the same timestamp as recovery does not duplicate the episode', () => {
  const db = new Database(':memory:');
  try {
    ensureTriggerHealth(db);
    db.exec('CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT, updated_at TEXT, error TEXT)');
    const insert = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?, ?)');
    const policy = loadTriggerHealthPolicy();
    insert.run('x', '2026-12-12T00:00:00Z', 'exception', '2026-12-12T00:00:00Z', 'first');
    syncTriggerHealth(db, 'x', 'OWNER', new Date('2026-12-12T00:00:00Z'), policy);
    insert.run('x', '2026-12-12T01:00:00Z', 'done', '2026-12-12T02:00:00Z', null);
    insert.run('x', '2026-12-12T02:00:00Z', 'exception', '2026-12-12T02:00:00Z', 'second');
    syncTriggerHealth(db, 'x', 'OWNER', new Date('2026-12-12T02:00:00Z'), policy);
    syncTriggerHealth(db, 'x', 'OWNER', new Date('2026-12-12T02:00:00Z'), policy);
    expect(db.query('SELECT first_at, closed_at, cause FROM graph_trigger_health ORDER BY id').all()).toEqual([
      { first_at: '2026-12-12T00:00:00Z', closed_at: '2026-12-12T02:00:00Z', cause: 'first' },
      { first_at: '2026-12-12T02:00:00Z', closed_at: null, cause: 'second' },
    ]);
  } finally { db.close(); }
});

test('equal observation timestamps still separate episodes by scheduled window', () => {
  const db = new Database(':memory:');
  try {
    ensureTriggerHealth(db);
    db.exec('CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT, updated_at TEXT, error TEXT)');
    const insert = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?, ?)');
    const policy = loadTriggerHealthPolicy();
    const at = '2026-12-12T02:00:00Z';
    insert.run('x', '2026-12-12T00:00:00Z', 'exception', at, 'first');
    syncTriggerHealth(db, 'x', 'OWNER', new Date(at), policy);
    insert.run('x', '2026-12-12T01:00:00Z', 'done', at, null);
    insert.run('x', '2026-12-12T02:00:00Z', 'exception', at, 'second');
    syncTriggerHealth(db, 'x', 'OWNER', new Date(at), policy);
    syncTriggerHealth(db, 'x', 'OWNER', new Date(at), policy);
    expect(db.query('SELECT closed_at, cause FROM graph_trigger_health ORDER BY id').all()).toEqual([
      { closed_at: at, cause: 'first' }, { closed_at: null, cause: 'second' },
    ]);
  } finally { db.close(); }
});

describe('overview owner normalization', () => {
  test('normalizes seat, steward, orchestrator, and external owner samples', () => {
    expect(normalizeOverviewOwner('seat:TC')).toBe('seat:TC');
    expect(normalizeOverviewOwner('TC')).toBe('seat:TC');
    expect(normalizeOverviewOwner('steward')).toBe('steward:default');
    expect(normalizeOverviewOwner('orchestrator:dispatcher')).toBe('orchestrator:dispatcher');
    expect(normalizeOverviewOwner('external:partner')).toBe('external:partner');
    expect(normalizeOverviewOwner(undefined)).toBe('unassigned');
  });

  test('owner filters preserve collected row totals and independently collected capacity', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ovw-owner-root-'));
    const seatEraDir = mkdtempSync(join(tmpdir(), 'ovw-owner-seat-'));
    const now = Date.parse('2026-10-08T03:00:00.000Z');
    const samples = ['TC', 'steward', 'orchestrator:dispatcher', 'external:partner'] as const;
    const cards = samples.map((seat, index) => ({ id: String(index), text: '', seat, status: 'handed', createdAt: '2026-10-08T00:00:00.000Z', history: [] } as TaskCard));
    mkdirSync(join(seatEraDir), { recursive: true });
    writeFileSync(join(seatEraDir, 'dispatcher-OP.out'), '03:00:00 Pod 10/46 · 로컬 0/0\n');
    const collect = (owner?: string) => collectOverview({ sinceMs: 3_600_000, sinceLabel: '최근 1h', now, root, seatEraDir, ...(owner ? { owner } : {}) }, {
      listSchedules: () => [], listChecklist: () => ({ version: '', released: '', dev: '', history: [], items: [] }),
      readRuns: () => [], readCards: () => cards, ledger: () => [], poolSpec: () => null, ps: () => '',
      gitLog: () => ({ lines: [], observedAt: new Date(now).toISOString() }),
    });
    const baseline = await collect();
    expect(baseline.tasks.capacity.status).toBe('ok');
    const baselineCapacity = baseline.tasks.capacity.value;
    const baselineRows = baseline.tasks.byOwner.value!;
    const originalCount = Object.values(baselineRows).reduce((count, row) => count + row.handed, 0);
    expect(originalCount).toBe(4);
    let filteredTotal = 0;
    for (const sample of samples) {
      const owner = normalizeOverviewOwner(sample);
      const kind = owner.slice(0, owner.indexOf(':'));
      const selected = await collect(kind);
      const selectedTotal = Object.values(selected.tasks.byOwner.value!).reduce((count, row) => count + row.handed, 0);
      expect(selectedTotal).toBe(1);
      filteredTotal += selectedTotal;
      expect(selected.tasks.capacity).toEqual(baseline.tasks.capacity);
      expect(selected.tasks.capacity.value).toEqual(baselineCapacity);
    }
    expect(filteredTotal).toBe(originalCount);
    expect(matchesOverviewOwner('unassigned', 'unassigned')).toBe(true);
    expect(ownerRows([{ id: 'unassigned', text: '', seat: undefined, status: 'handed', createdAt: '2026-10-08T00:00:00.000Z', history: [] } as TaskCard], '2026-10-07T15:00:00.000Z', 'unassigned')).toEqual({ unassigned: { handed: 1, launched: 0, prBound: 0, failed: 0, launchFailed: 0 } });
  });
});
