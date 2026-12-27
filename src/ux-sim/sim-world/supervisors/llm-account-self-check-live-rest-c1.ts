// LLM-ACCOUNT-SELF-CHECK-LIVE-REST-C1 — Guardian supply tick live reader writes lease-transition row when account is exhausted
// Real path: runResidentPulse -> worldFacet -> runGuardianSupplyAccountSelfCheck -> runLiveAccountSelfCheck -> decideAccountSelfCheck -> appendAct.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { runLiveAccountSelfCheck } from '../../../kit/resource-facts/llm-account-self-check.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import { appendAct, capacityJointPath, judgeActs, loadWorldRowsPolicy, readActs } from '../../../kit/res-organs/world-rows-live.js';
import { llmUsageCachePath, readLlmUsageSnapshot, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-ACCOUNT-SELF-CHECK-LIVE-REST-C1',
    title: 'Guardian supply tick live reader writes lease-transition row when account is exhausted',
    async run(ctx) {
      const nowMs = Date.parse('2026-12-25T01:00:00.000Z');
      const now = new Date(nowMs);
      const policy = loadWorldRowsPolicy();
      const baseWorld = calm();

      // 1) C1: Live Guardian supply tick with exhausted leased account (codex:default=100%, third=40%) writes a lease-transition row.
      const root1 = join(ctx.universeRoot, 'exhausted-lease');
      mkdirSync(root1, { recursive: true });
      const mem1 = fileMemory(root1, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
      mem1.setLevel('L1', 'OP', 'C1 sim', now);
      const dispatches: Array<{ action: string; target: string; account?: string }> = [];
      const input1 = {
        ...baseWorld,
        nowMs,
        accounts: {
          usageAt: now.toISOString(),
          usage: [
            { provider: 'codex', account: 'default', usedPct: 100 },
            { provider: 'codex', account: 'third', usedPct: 40 },
          ],
          leases: [
            { host: 'minim5', provider: 'codex', account: 'default', expiresAt: new Date(nowMs + 86_400_000).toISOString() },
          ],
        },
      };
      const deps1: PulseDeps = {
        stateRoot: root1,
        now,
        memory: mem1,
        probes: () => [],
        fuelSnapshot: () => null,
        refreshFuel() {},
        credentials: () => [],
        scanSecrets: () => [],
        supervisors: () => [],
        beat() {},
        post: () => 1,
        heavy: () => { throw new Error('Unexpected heavy view'); },
        world: () => ({ input: input1, policy }),
        worldLedger: () => ({
          append: row => { appendAct(root1, row); },
          judge: (still, afterMin, defer) => judgeActs(root1, still, nowMs, afterMin, defer),
          outcomes: () => readActs(root1).outcomes,
          acts: () => readActs(root1).acts,
        }),
        worldAct: (action, target, _why, replacement) => {
          dispatches.push({ action, target, account: replacement?.account });
          return { ok: true, line: `account-lease ${target} (${replacement?.account ?? ''}): ok` };
        },
      };

      runResidentPulse(deps1);
      const actsAfterFirst = readActs(root1).acts;
      ctx.recorder.event('c1.first-tick', { acts: actsAfterFirst, dispatches });

      if (actsAfterFirst.length !== 1) {
        return simWorldFailure(`expected 1 lease-transition row after exhausted live tick, got ${actsAfterFirst.length}: ${JSON.stringify(actsAfterFirst)}`);
      }
      const row = actsAfterFirst[0]!;
      if (row.action !== 'account-lease' || row.target !== 'minim5' || !row.ok || row.via !== 'auto' || !row.line.includes('codex:default -> codex:third')) {
        return simWorldFailure(`unexpected lease-transition row: ${JSON.stringify(row)}`);
      }
      if (dispatches.length !== 1 || dispatches[0]!.target !== 'minim5' || dispatches[0]!.account !== 'third') {
        return simWorldFailure(`expected 1 worldAct dispatch to minim5 (third), got ${JSON.stringify(dispatches)}`);
      }
      if (!existsSync(capacityJointPath(root1)) || !readFileSync(capacityJointPath(root1), 'utf8').includes('account-lease')) {
        return simWorldFailure('expected capacity/joint.jsonl to record the supply lease-transition row');
      }

      // 2) Repeated tick immediately after must not write a duplicate lease-transition row or re-dispatch.
      runResidentPulse(deps1);
      const actsAfterSecond = readActs(root1).acts;
      if (actsAfterSecond.length !== 1 || dispatches.length !== 1) {
        return simWorldFailure(`expected dedupe on repeated tick (1 act, 1 dispatch), got ${actsAfterSecond.length} acts, ${dispatches.length} dispatches`);
      }

      // 3) Edges & fail-closed: below-cap (99%), unknown (null), expired lease, and unobservable accounts write 0 rows.
      const root2 = join(ctx.universeRoot, 'edges-no-transition');
      mkdirSync(root2, { recursive: true });
      const mem2 = fileMemory(root2, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
      mem2.setLevel('L1', 'OP', 'C1 edges', now);
      const input2 = {
        ...baseWorld,
        nowMs,
        accounts: {
          usageAt: now.toISOString(),
          usage: [
            { provider: 'codex', account: 'default', usedPct: 99 },
            { provider: 'codex', account: 'mystery', usedPct: null },
            { provider: 'codex', account: 'third', usedPct: 10 },
          ],
          leases: [
            { host: 'host-99', provider: 'codex', account: 'default', expiresAt: new Date(nowMs + 86_400_000).toISOString() },
            { host: 'host-null', provider: 'codex', account: 'mystery', expiresAt: new Date(nowMs + 86_400_000).toISOString() },
            { host: 'host-expired', provider: 'codex', account: 'default', expiresAt: new Date(nowMs - 1000).toISOString() },
          ],
        },
      };
      runResidentPulse({
        ...deps1,
        stateRoot: root2,
        memory: mem2,
        world: () => ({ input: input2, policy }),
        worldLedger: () => ({
          append: row => { appendAct(root2, row); },
          judge: () => [],
          outcomes: () => [],
          acts: () => readActs(root2).acts,
        }),
        worldAct: () => { throw new Error('must not dispatch on non-exhausted/unknown/expired edges'); },
      });
      if (readActs(root2).acts.length !== 0) {
        return simWorldFailure(`expected 0 transition rows for 99%/null/expired edges, got ${JSON.stringify(readActs(root2).acts)}`);
      }

      // 4) E1 pinned: stale usage sample triggers exactly one fresh measurement in runLiveAccountSelfCheck.
      const rootE1 = join(ctx.universeRoot, 'e1-pinned');
      const cachePath = llmUsageCachePath(rootE1);
      writeLlmUsageSnapshot(cachePath, {
        ts: nowMs - 15 * 60_000,
        accounts: [{ provider: 'codex', account: 'default', usedPercent: 10, status: 'ok' }],
      });
      let refreshes = 0;
      const e1 = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        {
          stateRoot: rootE1,
          now: () => nowMs,
          refreshUsage: () => {
            refreshes += 1;
            writeLlmUsageSnapshot(cachePath, {
              ts: nowMs,
              accounts: [
                { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
                { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
              ],
            });
            return readLlmUsageSnapshot(cachePath);
          },
        },
      );
      if (!e1.refreshed || refreshes !== 1 || !isDeepStrictEqual(e1.decision?.action, { kind: 'lease', provider: 'codex', to: 'third', usedPercent: 40 })) {
        return simWorldFailure(`E1 behavior regressed: ${JSON.stringify(e1)}`);
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: dispatches.length + refreshes,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
