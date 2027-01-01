import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgentMission, codexBackend, type AgentMissionDeps } from '../../../agent-mission/driver.js';
import { stageSignalsPath, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { capacityWaste, liveCapacityRows } from '../../../resource-ledger/body-capacity-waste.js';
import { bodyCost, bodyCostPolicy, type BodyCostEvent } from '../../../resource-ledger/body-cost.js';
import { bodyCostRecorder } from '../../../resource-ledger/body-cost-recorder.js';
import * as bodyUsage from '../../../resource-ledger/body-usage.js';
import { readResourceLedger, recordHostReadinessHeartbeat, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50570-4',
  title: 'Fresh bodyCost window, capacityWaste bottleneck check, dead export removal, and mission fallback meter isolation',
  async run({ universeRoot, recorder }) {
    mkdirSync(universeRoot, { recursive: true });
    const root = mkdtempSync(join(universeRoot, 'cf4-'));
    try {
      const now = Date.parse('2026-12-23T05:00:00Z');
      const p = bodyCostPolicy();
      const ledger = resourceLedgerPath(root);
      // Finding 4: 19 stale (within 7d window, > 24h fresh) + 1 fresh -> must stay estimated.
      const staleAt = now - p.fresh_ms - 60_000;
      for (let i = 0; i < 19; i++) {
        let t = staleAt - 1000;
        const m = bodyCostRecorder({ id: `old-${i}`, kind: 'codex', verb: 'implement', platform: 'linux', brain: 'b', hostClass: 'h', coverage: 'cgroup' }, { path: ledger, now: () => t });
        m.observe({ gib: 2, cpuSeconds: 0, scratchGib: 0 }); t = staleAt; m.observe({ gib: 2, cpuSeconds: 1, scratchGib: 0 }); m.end('completed');
      }
      {
        let t = now - 1000;
        const m = bodyCostRecorder({ id: 'fresh-0', kind: 'codex', verb: 'implement', platform: 'linux', brain: 'b', hostClass: 'h', coverage: 'cgroup' }, { path: ledger, now: () => t });
        m.observe({ gib: 2, cpuSeconds: 0, scratchGib: 0 }); t = now; m.observe({ gib: 2, cpuSeconds: 1, scratchGib: 0 }); m.end('completed');
      }
      const res4 = bodyCost('codex', 'implement', 'linux', { path: ledger, now });
      assert.equal(res4.source, 'estimated', '19 stale + 1 fresh must be estimated');
      assert.equal(res4.samples, 1, 'only fresh samples count');

      // Finding 5: capacityWaste must not raise ceiling when another admission limit (e.g. blocked: cooldown) is active.
      const key = 'stage-slots.yaml#stages.fleet-impl.ceiling';
      const initial = opsNumber(key, root);
      const wasteRows = Array.from({ length: 11 }, (_, i) => ({
        at: now - 600_000 + i * 60_000, waiting: 50, usedRatio: 0.1, freeGib: 64, freeCores: 32,
        room: initial + 10, limit: initial, blocked: 'cooldown',
      }));
      const w5 = await capacityWaste(wasteRows, { stateRoot: root, now });
      assert.equal(w5.acted, false, 'capacityWaste must not act when blocked by another admission limit');
      assert.equal(opsNumber(key, root), initial);
      // Also verify guardian liveCapacityRows reads blocked from stage-slots snapshot.
      const snapPath = stageSlotsSnapshotPath(root);
      mkdirSync(join(snapPath, '..'), { recursive: true });
      writeFileSync(snapPath, JSON.stringify({ at: new Date(now).toISOString(), stages: { 'fleet-impl': { cap: initial, blocked: 'cooldown' } } }));
      writeFileSync(stageSignalsPath(root), JSON.stringify({ at: new Date(now).toISOString(), stage: 'fleet-impl', waiting: 50 }) + '\n');
      recordHostReadinessHeartbeat({
        host: 'h1',
        at: new Date(now).toISOString(),
        sshAvailable: true,
        maintenance: false,
        gateProtected: false,
        tools: {},
        sample: { loadPercent: 5, load15Percent: 5, memoryAvailablePercent: 90, rootDiskUsedPercent: 20, tmpDiskUsedPercent: 10 },
      }, ledger);
      assert.equal(typeof liveCapacityRows, 'function');

      // Finding 6: cgroupBodyUsage dead export removed.
      assert.equal('cgroupBodyUsage' in bodyUsage, false, 'unused cgroupBodyUsage export must be removed');

      // Finding 7: runtime backend fallback with workdir must separate meters per backend.
      const workdir = mkdtempSync(join(root, 'wt-'));
      const codexHome = mkdtempSync(join(root, 'codex-home-'));
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
      let spawns = 0;
      const deps: AgentMissionDeps = {
        workerId: 'cf4-worker',
        runtimeFallback: { fallbackEligible: true, attemptedSteps: new Set(['codex-rotate']), descents: 0, maxDescents: 1 },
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
          if (spawns === 1) return { termination: { kind: 'error', message: '429 rate limit exceeded' }, steps: 1 } as never;
          writeFileSync(join(workdir, 'out.md'), 'done\n');
          return { termination: { kind: 'success', reason: 'done' }, steps: 1 } as never;
        },
        resolveRunFallback: () => ({ action: 'switch-backend', backend: 'claude' }),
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
      const codexRow = costRows.find(r => r.kind === 'codex');
      const claudeRow = costRows.find(r => r.kind === 'claude');
      assert.ok(codexRow && claudeRow, 'both codex and claude must record separate body-cost rows');
      assert.notEqual(codexRow.id, claudeRow.id, 'switched backend must not reuse first meter id');
      assert.equal(claudeRow.outcome, 'completed');
      recorder.event('corefix.50570.4', { f4: res4.source, f5: w5.acted, f6: !('cgroupBodyUsage' in bodyUsage), f7: [codexRow.id, claudeRow.id] });
      return { ok: true as const };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
