// BROWSER-WORKER-KIND — Aside browser worker registration, 6 contract operations,
// PTY-bytes=0 capability declaration, stalled classification, and v3->v4 SQLite migration.
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BROWSER_WORKER_CAPABILITY, WORKER_OPERATIONS } from '../../worker/contract.js';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../els/worker-registry.js';
import {
  createBrowserWorkerAdapter,
  parseBrowserWorkerCapability,
  type AsideBrowserTaskRunner,
  type AsideTaskObservation,
  type AsideTaskSpawnInput,
} from './browser-worker.js';
import { migrateWorkerRegistry, WORKER_REGISTRY_SCHEMA_VERSION } from './schema.js';
import { WorkerRegistryStore } from './store.js';
import { parseWorldPolicy } from '../../browser-world/policy.js';
import { WorldBridge } from '../../browser-world/bridge.js';

const FIXED = new Date('2026-12-02T05:00:00.000Z');

function createFakeAsideRunner(overrides?: Partial<AsideBrowserTaskRunner>) {
  const calls = {
    spawn: [] as AsideTaskSpawnInput[],
    send: [] as Array<{ workerId: string; command: string }>,
    steer: [] as Array<{ workerId: string; directive: string }>,
    stop: [] as Array<{ workerId: string; reason?: string }>,
  };
  let nextObs: AsideTaskObservation = {
    state: 'working',
    url: 'https://preview.elanous.test/dashboard',
    title: 'Preview App',
    text: 'All cards loaded',
    screenshotPath: '/tmp/aside-shot-1.png',
  };

  const runner: AsideBrowserTaskRunner = {
    async spawn(input) {
      calls.spawn.push(input);
      return { taskRef: `aside-${input.id}` };
    },
    async observe() {
      return nextObs;
    },
    async send(workerId, command) {
      calls.send.push({ workerId, command });
      return { ok: true, output: `executed:${command}` };
    },
    async steer(workerId, directive) {
      calls.steer.push({ workerId, directive });
    },
    async collect() {
      return {
        ok: true,
        summary: 'Preview scenario passed (3/3 checks)',
        issues: [],
        evidence: ['/tmp/aside-shot-1.png'],
      };
    },
    async stop(workerId, reason) {
      calls.stop.push({ workerId, reason });
    },
    ...overrides,
  };

  return {
    runner,
    calls,
    setObservation(obs: AsideTaskObservation) {
      nextObs = obs;
    },
  };
}

describe('BROWSER-WORKER-KIND: kind=browser capability + Aside task worker adapter', () => {
  test('spawn → observe(ptyBytes=0) → send(aside exec) → steer → collect(done) on Nexus WorkerRegistryStore + els projection', async () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    const elsRegistry = createUnifiedWorkerRegistry({ store, now: () => FIXED });
    const fake = createFakeAsideRunner();
    const adapter = createBrowserWorkerAdapter({ store, runner: fake.runner, elsRegistry, now: () => FIXED });

    try {
      expect(adapter.capability).toEqual(BROWSER_WORKER_CAPABILITY);
      expect(adapter.capability.ptyBytes).toBe(0);
      expect([...adapter.capability.operations]).toEqual([...WORKER_OPERATIONS]);

      const row = await adapter.spawn({
        id: 'aside-coevo-r1',
        goal: 'Inspect deployed preview checkout flow',
        url: 'https://preview.elanous.test/checkout',
        host: 'mshq',
        owner: 'TC',
      });

      expect(row.kind).toBe('browser');
      expect(row.actualState).toBe('working');
      expect(row.host).toBe('mshq');
      expect(parseBrowserWorkerCapability(row)).toMatchObject({
        kind: 'browser',
        ptyBytes: 0,
        sendVia: 'aside-exec',
        operations: [...WORKER_OPERATIONS],
      });

      // Projected into els UnifiedWorkerRegistry with place.runtime='browser' (single source of truth).
      const elsRows = elsRegistry.list();
      expect(elsRows).toHaveLength(1);
      expect(elsRows[0]).toMatchObject({
        id: 'aside-coevo-r1',
        kind: 'browser',
        host: 'mshq',
        place: { runtime: 'browser', host: 'mshq' },
        state: 'working',
      });

      // observe returns screenshot/text/state with ptyBytes=0
      const obs = await adapter.observe('aside-coevo-r1');
      expect(obs.ptyBytes).toBe(0);
      expect(obs.screenshotPath).toBe('/tmp/aside-shot-1.png');
      expect(obs.url).toBe('https://preview.elanous.test/dashboard');
      expect(obs.state).toBe('working');

      // send (`aside exec`) + steer
      const sent = await adapter.send('aside-coevo-r1', 'click "#submit-order"');
      expect(sent).toEqual({ ok: true, output: 'executed:click "#submit-order"' });
      await adapter.steer('aside-coevo-r1', 'Verify confirmation toast text');
      expect(fake.calls.send).toHaveLength(1);
      expect(fake.calls.steer).toEqual([{ workerId: 'aside-coevo-r1', directive: 'Verify confirmation toast text' }]);

      // collect transitions worker to terminal done
      const collected = await adapter.collect('aside-coevo-r1');
      expect(collected.ok).toBe(true);
      expect(store.getWorker('aside-coevo-r1')?.actualState).toBe('done');
      expect(adapter.listBrowserWorkers()).toHaveLength(1);

      // Watch ledger recorded registered -> output -> tool -> steer -> state(done) -> result
      const watchTypes = store.eventsSince(0).map((e) => e.type);
      expect(watchTypes).toContain('registered');
      expect(watchTypes).toContain('output');
      expect(watchTypes).toContain('tool');
      expect(watchTypes).toContain('steer');
      expect(watchTypes).toContain('result');

      // Terminal worker refuses send/steer (fail-closed)
      await expect(adapter.send('aside-coevo-r1', 'reload')).rejects.toThrow(/terminal browser worker/);
      await expect(adapter.steer('aside-coevo-r1', 'retry')).rejects.toThrow(/terminal browser worker/);
    } finally {
      elsRegistry.dispose();
      store.close();
    }
  });

  test('observe classifies Aside not-running/auth-timeout into stalled and steer resumes working', async () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    const fake = createFakeAsideRunner();
    const adapter = createBrowserWorkerAdapter({ store, runner: fake.runner, now: () => FIXED });

    try {
      await adapter.spawn({ id: 'aside-stall-1', goal: 'Check login session' });
      fake.setObservation({
        rawRun: { stdout: '', stderr: "Error: Aside isn't running", exitCode: 1 },
      });

      const obs = await adapter.observe('aside-stall-1');
      expect(obs.asideStatus?.kind).toBe('not-running');
      expect(obs.state).toBe('stalled');
      expect(store.getWorker('aside-stall-1')?.actualState).toBe('stalled');

      // Steering a stalled browser worker resumes it to working
      await adapter.steer('aside-stall-1', 'Retry on fallback host');
      expect(store.getWorker('aside-stall-1')?.actualState).toBe('working');
    } finally {
      store.close();
    }
  });

  test('stop terminates browser worker via adapter and emits completion when registered in separate els registry', async () => {
    const store = new WorkerRegistryStore(':memory:', () => FIXED);
    const elsRegistry = createUnifiedWorkerRegistry({ now: () => FIXED });
    const fake = createFakeAsideRunner();
    const adapter = createBrowserWorkerAdapter({ store, runner: fake.runner, elsRegistry, now: () => FIXED });

    try {
      const completions: WorkerCompletionEvent[] = [];
      elsRegistry.onCompletion((ev) => completions.push(ev));

      await adapter.spawn({ id: 'aside-stop-1', goal: 'Run long survey' });
      expect(await adapter.stop('aside-stop-1', 'user cancelled')).toBe(true);
      expect(fake.calls.stop).toEqual([{ workerId: 'aside-stop-1', reason: 'user cancelled' }]);
      expect(store.getWorker('aside-stop-1')?.actualState).toBe('failed');
      expect(completions).toHaveLength(1);
      expect(completions[0]).toMatchObject({
        workerId: 'aside-stop-1',
        kind: 'browser',
        outcome: 'stopped',
        reason: 'user cancelled',
      });
      expect(await adapter.stop('missing-browser-worker')).toBe(false);
    } finally {
      elsRegistry.dispose();
      store.close();
    }
  });

  test('migrateWorkerRegistry v3 → v4 preserves existing workers and enables kind=browser inserts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wr-v4-'));
    const dbPath = join(dir, 'worker-registry.db');
    try {
      // Simulate pre-v4 database with v3 CHECK constraint (without 'browser').
      const legacy = new Database(dbPath);
      legacy.exec(`
        PRAGMA user_version = 3;
        CREATE TABLE workers (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('shell','script','inline-agent','pane-agent','cli')),
          goal TEXT, command TEXT, host TEXT, parent TEXT, fanout TEXT, owner TEXT, budget TEXT, isolation TEXT,
          generation INTEGER NOT NULL DEFAULT 1,
          role TEXT CHECK (role IS NULL OR role IN ('king','op','coord','peer','child')),
          siblings_json TEXT, children_json TEXT, cost_ms INTEGER, latency_ms INTEGER, risk TEXT,
          capabilities_json TEXT,
          desired_state TEXT CHECK (desired_state IS NULL OR desired_state IN ('working','idle','needs-approval','done','failed','stalled')),
          actual_state TEXT NOT NULL DEFAULT 'working' CHECK (actual_state IN ('working','idle','needs-approval','done','failed','stalled')),
          pane_id TEXT, event_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO workers (id, kind, goal, actual_state, created_at, updated_at)
        VALUES ('legacy-shell-1', 'shell', 'keep me', 'working', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
      `);
      migrateWorkerRegistry(legacy);
      const ver = legacy.query('PRAGMA user_version').get() as { user_version: number };
      expect(ver.user_version).toBe(WORKER_REGISTRY_SCHEMA_VERSION);
      legacy.close();

      // Reopen via WorkerRegistryStore: legacy row preserved AND kind='browser' now succeeds.
      const store = new WorkerRegistryStore(dbPath, () => FIXED);
      try {
        expect(store.getWorker('legacy-shell-1')?.goal).toBe('keep me');
        const browserRow = store.registerWorker({
          id: 'migrated-browser-1',
          kind: 'browser',
          goal: 'Verify after v4 migration',
          bindings: ['mcp', 'cli', 'http'],
          capabilities: BROWSER_WORKER_CAPABILITY as unknown as Readonly<Record<string, unknown>>,
        });
        expect(browserRow.kind).toBe('browser');
        expect(parseBrowserWorkerCapability(browserRow)?.ptyBytes).toBe(0);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('records existing browser coverage for Korean-document and certificate-handoff scene', async () => {
    const policy = parseWorldPolicy();
    let koreanDocument = false;
    expect((koreanDocument = policy.verbs.some((verb) =>
      verb.id === 'hwp' && verb.via === 'mcp' && verb.tool === 'skill_exec' &&
      verb.args.skill === 'hangul-docs' && verb.args.task.includes('output={doc_path}.hwpx'),
    ))).toBe(true);
    {
      const dir = mkdtempSync(join(tmpdir(), 'browser-certificate-'));
      const unexpected = async (): Promise<never> => { throw Error('Manual handoff must not execute a tool'); };
      try {
        const bridge = new WorldBridge({ policy, configDir: dir, home: dir, surface: 'companion', log: () => {},
          ports: { listTools: async () => [], callTool: unexpected, runCli: unexpected, runLocal: unexpected } });
        const report = await bridge.run({ verb: 'kr-site-handoff', ctx: { url: 'https://site.example/application?secret=1', title: 'Application', input: 'certificate' } });
        expect(report.status).toBe('waiting');
        if (report.status !== 'waiting') throw Error('Certificate report did not create a card');
        expect(report.card).toMatchObject({ status: 'pending', browserTarget: 'person-browser', manualBrowserAction: true, url: 'https://site.example/application' });
        expect(bridge.ledger.get(report.receipt.id)).toMatchObject({ status: 'waiting', code: 'kr-site-certificate', card: report.card.id });
        const decision = await bridge.decide(report.card.id, 'approve', 'companion');
        expect(decision).toMatchObject({ status: 'ok', text: 'Approved. Complete this action in the browser tab.', receipt: { status: 'ok', card: report.card.id } });
        expect(bridge.ledger.card(report.card.id)).toMatchObject({ status: 'approved', answeredVia: 'companion' });
        if (!('receipt' in decision)) throw Error('Decision did not record a receipt');
        expect(bridge.ledger.get(decision.receipt.id)).toMatchObject({ status: 'ok', action: 'kr-site-handoff', card: report.card.id });
        const certificateHandoff = decision.status === 'ok' &&
          bridge.ledger.card(report.card.id)?.status === 'approved' &&
          bridge.ledger.get(decision.receipt.id)?.action === 'kr-site-handoff';
        expect(koreanDocument && certificateHandoff).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const dir = mkdtempSync(join(tmpdir(), 'browser-certificate-'));
    try {
      const unexpected = async (): Promise<never> => { throw new Error('Manual handoff must not run a tool'); };
      const bridge = new WorldBridge({ policy, configDir: dir, home: dir, surface: 'companion', log: () => {},
        ports: { listTools: async () => [], callTool: unexpected, runCli: unexpected, runLocal: unexpected } });
      const report = await bridge.run({ verb: 'kr-site-handoff', ctx: {
        url: 'https://site.example/application?secret=private', title: 'private title', page: 'private page', input: 'certificate',
      } });
      expect(report.status).toBe('waiting');
      if (report.status !== 'waiting') throw new Error('Expected a manual handoff card');
      expect(report.card).toMatchObject({ status: 'pending', manualBrowserAction: true, browserTarget: 'person-browser', url: 'https://site.example/application' });
      expect(bridge.ledger.get(report.receipt.id)).toMatchObject({ action: 'kr-site-handoff', status: 'waiting', code: 'kr-site-certificate', card: report.card.id, url: 'https://site.example/application' });
      const decision = await bridge.decide(report.card.id, 'approve', 'companion');
      expect(decision.status).toBe('ok');
      expect(decision.text).toBe('Approved. Complete this action in the browser tab.');
      if (!('receipt' in decision)) throw new Error('Expected a decision receipt');
      expect(bridge.ledger.get(decision.receipt.id)).toMatchObject({ action: 'kr-site-handoff', status: 'ok', card: report.card.id });
      expect(bridge.ledger.card(report.card.id)).toMatchObject({ status: 'approved', answeredVia: 'companion', receipt: decision.receipt.id });
      expect(bridge.ledger.list()).toHaveLength(2);
      expect(JSON.stringify({ rows: bridge.ledger.list(), cards: bridge.ledger.cards() })).not.toContain('private');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
