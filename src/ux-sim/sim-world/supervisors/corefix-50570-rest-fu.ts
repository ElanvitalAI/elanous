import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgentMission, codexBackend, type AgentMissionDeps } from '../../../agent-mission/driver.js';
import { fleetRoomRows, stageSignalsPath, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { parse } from 'yaml';
import { opsNumber, policiesDir } from '../../../kit/ops-values/reader.js';
import { capacityWaste, liveCapacityRows } from '../../../resource-ledger/body-capacity-waste.js';
import { bodyCost, type BodyCostEvent } from '../../../resource-ledger/body-cost.js';
import { bodyCostRecorder } from '../../../resource-ledger/body-cost-recorder.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordHostReadinessHeartbeat, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50570-REST-FU',
  title: 'Measured room, blocked growth and separate backend meters',
  async run({ universeRoot, recorder }) {
    mkdirSync(universeRoot, { recursive: true });
    const root = mkdtempSync(join(universeRoot, 'cf4-'));
    try {
      const now = Date.now();
      const ledger = resourceLedgerPath(root);
      const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const;
      const prior = Object.fromEntries(keys.map(k => [k, process.env[k]])) as Record<typeof keys[number], string | undefined>;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = join(root, 'facts.json');
      writeFileSync(process.env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: {} }));
      try {
      // source: graphs/policies/body-cost.yaml — incomplete samples remain estimates.
      const host = { ...missionFact('h1', now, false), ncpu: 32, memAvailGb: 50 };
      const room = () => fleetRoomRows([host], now, new Map(), root)[0]!.free;
      const before = room();
      const appendSample = (i: number) => {
        let t = now - 1000;
        const m = bodyCostRecorder({ id: `sample-${i}`, kind: 'codex', verb: 'mission', platform: 'linux', brain: 'codex', hostClass: 'x64', coverage: 'cgroup' }, { path: ledger, now: () => t });
        m.observe({ gib: 16, cpuSeconds: 0, scratchGib: 0 });
        t = now; m.observe({ gib: 16, cpuSeconds: 4, scratchGib: 0 }); m.end('completed');
      };
      appendSample(0);
      assert.equal(bodyCost('codex', 'mission', 'linux', { path: ledger, now }).source, 'estimated');
      assert.equal(room(), 3, 'an estimate cannot alter room');
      // source: graphs/policies/body-cost.yaml
      for (let i = 1; i < 20; i++) appendSample(i);
      assert.equal(bodyCost('codex', 'mission', 'linux', { path: ledger, now }).source, 'measured');
      const after = room();
      assert.equal(before, 3);
      assert.equal(after, 1);

      // Publish a synthetic ready host through the real world ledger, then feed the guardian live rows.
      const at = new Date(now).toISOString();
      // source: graphs/policies/stage-slots.yaml — exceed the fleet ceiling with synthetic ready hosts.
      const names = Array.from({ length: 50 }, (_, i) => `host-${i}`);
      recordWorldEvents(names.map(name => ({ event: 'world-actor' as const, at, by: 'loop:heal/readiness', actor: { id: `host:${name}`, host: name, kind: 'host' as const, mode: 'owner' as const, registered: true, owner: 'RES', meta: { ...host, host: name, factsAt: at, registryHealth: 'ready' } } })), ledger);
      resetResourceFactsCache();
      const key = 'stage-slots.yaml#stages.fleet-impl.ceiling';
      const initial = opsNumber(key, root);
      const snapPath = stageSlotsSnapshotPath(root);
      mkdirSync(join(snapPath, '..'), { recursive: true });
      writeFileSync(snapPath, JSON.stringify({ at, stages: { 'fleet-impl': { cap: initial, blocked: 'host-room' } } }));
      // source: graphs/policies/body-cost.yaml — cover the complete waste window at policy cadence.
      const policy = (parse(readFileSync(join(policiesDir(), 'body-cost.yaml'), 'utf8')) as { waste: { duration_ms: number; max_gap_ms: number } }).waste;
      const signals: string[] = [];
      for (let t = now - policy.duration_ms; t <= now; t += policy.max_gap_ms) {
        const time = new Date(t).toISOString();
        signals.push(JSON.stringify({ at: time, stage: 'fleet-impl', waiting: 50 }));
        for (const name of names) recordHostReadinessHeartbeat({ host: name, at: time, sshAvailable: true, maintenance: false, gateProtected: false, tools: {},
          sample: { loadPercent: 5, load15Percent: 5, memoryAvailablePercent: 90, rootDiskUsedPercent: 20, tmpDiskUsedPercent: 10 } }, ledger);
      }
      writeFileSync(stageSignalsPath(root), signals.join('\n') + '\n');
      const rows = await liveCapacityRows(root, now);
      assert.ok(rows.length > 1, 'live rows must include heartbeat history');
      assert.equal(rows.at(-1)?.blocked, 'host-room');
      // The host must have enough physical room to lift the ceiling absent the other blocker.
      assert.ok(rows.at(-1)!.room > initial, `physical room ${rows.at(-1)!.room} must exceed ceiling ${initial}`);
      const waste = await capacityWaste(rows, { stateRoot: root, now });
      assert.equal(waste.acted, false);
      assert.equal(waste.binding, 'host-room');
      assert.equal(opsNumber(key, root), initial);
      // Runtime fallback uses real mission meters; only the PTY and brain are synthetic.
      const workdir = mkdtempSync(join(root, 'wt-'));
      const codexHome = mkdtempSync(join(root, 'codex-home-'));
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
      let spawns = 0;
      const large = join(workdir, 'failed-body.bin');
      const deps: AgentMissionDeps = {
        workerId: 'cf4-worker',
        runtimeFallback: { fallbackEligible: true, attemptedSteps: new Set(['codex-rotate']), descents: 0, maxDescents: 2 },
        initialTsc: { ran: true, diagnostics: [] },
        codexHomePorts: { accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => codexHome, fleet: () => false, owner: () => true },
        repoStatus: () => '',
        resolvePtyWebAddress: () => ({ webUrl: null, webUrlSource: null, pwaUnavailableReason: 'test' }) as never,
        startPty: (opts) => {
          spawns++;
          return {
            id: opts.id, pid: 0, kind: opts.kind, nickname: 'cf4', accessMode: 'auto',
            isAlive: () => true, canWrite: () => true, drainDelta: () => '',
            renderScreen: async () => '', renderScreenPng: async () => null,
            write() {}, kill() {},
          } as never;
        },
        runControlLoop: async () => {
          if (spawns === 1) writeFileSync(large, Buffer.alloc(1024 * 1024));
          if (spawns === 2) rmSync(large);
          if (spawns <= 2) return { termination: { kind: 'error', message: '429 rate limit exceeded' }, steps: 1 } as never;
          writeFileSync(join(workdir, 'out.md'), 'done\n');
          return { termination: { kind: 'success', reason: 'done' }, steps: 1 } as never;
        },
        resolveRunFallback: () => spawns === 1 ? { action: 'switch-backend', backend: 'claude' } : { action: 'codex-credits' },
        checkClaudeSubscription: () => ({ ok: true, status: 'ready', detail: 'synthetic' }) as never,
        emitContextEvent: () => {},
        emitDecision: () => true,
        isMissionAborted: () => false,
      };
      const prevState = process.env.ELANOUS_STATE_DIR;
      const prevCodexHome = process.env.CODEX_HOME;
      const prevCodexAccount = process.env.ELANOUS_CODEX_ACCOUNT;
      const prevCodexAccountHome = process.env.ELANOUS_CODEX_ACCOUNT_HOME;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.CODEX_HOME = codexHome;
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
      const missionLedger = resourceLedgerPath();
      try {
        const missionRes = await runAgentMission({
          branch: 'cf4',
          agent: codexBackend,
          mission: 'test fallback',
          repo: workdir,
          workdir,
          memory: false,
          resources: 'off',
          screensDir: join(root, 'screens'),
          evidence: { kind: 'doc', dirRel: '.', glob: /out\.md$/ },
        }, deps);
        assert.equal(missionRes.ok, true, JSON.stringify(missionRes));
      } finally {
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = prevCodexHome;
        if (prevCodexAccount === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
        else process.env.ELANOUS_CODEX_ACCOUNT = prevCodexAccount;
        if (prevCodexAccountHome === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
        else process.env.ELANOUS_CODEX_ACCOUNT_HOME = prevCodexAccountHome;
      }
      const costRows = readResourceLedger(missionLedger).filter((e): e is BodyCostEvent => e.event === 'body-cost' && String(e.id).startsWith('cf4-worker-'));
      const codexRows = costRows.filter(r => r.kind === 'codex');
      const codexRow = codexRows[0];
      const claudeRow = costRows.find(r => r.kind === 'claude');
      assert.ok(codexRow && claudeRow, 'both codex and claude must record separate body-cost rows');
      assert.notEqual(codexRow.id, claudeRow.id, 'switched backend must not reuse first meter id');
      assert.equal(costRows.length, 3);
      assert.equal(codexRow.outcome, 'failed');
      assert.equal(claudeRow.outcome, 'failed');
      assert.equal(codexRows[1]?.outcome, 'completed');
      assert.equal(new Set(costRows.map(r => r.id)).size, 3);
      assert.ok(codexRow.scratchGib! >= 1 / 1024, 'failed backend recorded its larger scratch cost');
      assert.ok(claudeRow.scratchGib! < codexRow.scratchGib!, 'failed scratch cost is not carried to Claude');
      assert.ok(codexRows[1]!.scratchGib! < codexRow.scratchGib!, 'failed scratch cost is not carried to the final backend');
      recorder.event('corefix.50570.rest', { before, after, blocked: rows.at(-1)?.blocked, outcomes: costRows.map(r => r.outcome) });
      return { ok: true as const };
      } finally {
        for (const k of keys) { if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; }
        resetResourceFactsCache();
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
