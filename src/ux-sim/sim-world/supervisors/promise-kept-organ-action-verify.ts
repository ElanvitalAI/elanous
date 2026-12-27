// PROMISE-KEPT-ORGAN-ACTION-VERIFY — FLEET-LEAD and REVIEW-LOOP block 4th no-effect action and journal next-tick verification
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeReport, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadIncidentPolicy, type IncidentIo } from '../../../kit/incident/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { loadCard } from '../../../loop-agent/card.js';
import { readJournal } from '../../../loop-agent/journal.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export async function verifyOrganActionPromise(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; diff: string }> {
  // ── 1. REVIEW-LOOP (loop-agent runtime + closedLoop + daily journal) ─────────────────────────────────────────
  const rlRoot = join(ctx.universeRoot, 'review-loop-verify');
  mkdirSync(rlRoot, { recursive: true });
  const rlCard0 = loadCard('review-loop');
  const rlCard = { ...rlCard0, rights: { ...rlCard0.rights, actions: ['review'], cooldownMin: 0, maxPerTick: 5 } };
  const rlMem = fileAgentMemory(join(rlRoot, 'loop-agents/review-loop'), rlCard.id, rlCard.supervisor);
  const incPolicy = loadIncidentPolicy().policy!;
  const incidents: IncidentIo = { stateRoot: rlRoot, policy: { ...incPolicy, readback: { ...incPolicy.readback, retry: 0 } } };

  let rlCalls = 0;
  let rlEscalations = 0;
  const rlEscalationKeys: string[] = [];
  let currentPr = 'pr:42';
  let probeMode: 'no-effect' | 'met' | 'unmeasured' = 'no-effect';

  const rlBody: AgentBody = {
    observe: () => ({ kpi: 1, subjects: [{ id: currentPr, kind: 'pr', summary: 'waiting review' }], facts: [] }),
    plan: () => [{ action: 'review', target: currentPr, why: `clear waiting review ${currentPr}` }],
    actions: {
      review: {
        describe: 'Dispatch review',
        run: (target) => {
          rlCalls++;
          return {
            ok: true,
            line: `dispatched review ${target}`,
            expectedImprovement: `review completes for ${target}`,
            readback: { action: 'review-done', target, deadlineMin: 1 },
          };
        },
      },
    },
    readback: (rb) => {
      if (rb.target === 'pr:43') return true;
      if (rb.target === 'pr:44') return null;
      return probeMode === 'met';
    },
  };
  const rlPorts: AgentPorts = {
    memory: rlMem,
    incidents,
    post: (key) => {
      if (key.startsWith('act-parked:')) {
        rlEscalations++;
        rlEscalationKeys.push(key);
      }
      return rlEscalations;
    },
    beat: () => {},
  };

  const rlT0 = Date.parse('2026-12-26T01:00:00Z');
  for (let i = 0; i < 5; i++) {
    await tickAgent(rlCard, rlBody, rlPorts, new Date(rlT0 + i * 2 * 60_000));
  }
  ctx.recorder.event('review-loop-no-effect', { rlCalls, rlEscalations, rlEscalationKeys });
  if (rlCalls !== 3) return simWorldFailure('REVIEW-LOOP 4th no-effect action not blocked', `expected 3 calls, got ${rlCalls}`);
  if (rlEscalations !== 1) return simWorldFailure('REVIEW-LOOP escalation count', `expected 1 escalation, got ${rlEscalations}`);

  // Positive control (met) & unmeasured control on distinct targets
  currentPr = 'pr:43';
  probeMode = 'met';
  await tickAgent(rlCard, rlBody, rlPorts, new Date(rlT0 + 12 * 60_000));
  await tickAgent(rlCard, rlBody, rlPorts, new Date(rlT0 + 14 * 60_000));

  currentPr = 'pr:44';
  probeMode = 'unmeasured';
  await tickAgent(rlCard, rlBody, rlPorts, new Date(rlT0 + 16 * 60_000));
  await tickAgent(rlCard, rlBody, rlPorts, new Date(rlT0 + 18 * 60_000));

  const rlRows = readJournal(rlMem.root, rlT0 - 60_000, rlT0 + 30 * 60_000);
  const rlActedPr42 = rlRows.filter(r => r.action === 'review' && r.target === 'pr:42' && !r.verification);
  const rlNoEffectPr42 = rlRows.filter(r => r.action === 'review' && r.target === 'pr:42' && r.verification === 'no-effect');
  const rlMetPr43 = rlRows.filter(r => r.action === 'review' && r.target === 'pr:43' && r.verification === 'met');
  const rlUnmeasuredPr44 = rlRows.filter(r => r.action === 'review' && r.target === 'pr:44' && r.verification === 'unmeasured');
  ctx.recorder.event('review-loop-journal', {
    actedPr42: rlActedPr42.length,
    noEffectPr42: rlNoEffectPr42.length,
    metPr43: rlMetPr43.length,
    unmeasuredPr44: rlUnmeasuredPr44.length,
  });
  if (rlActedPr42.length !== 3 || !rlActedPr42.every(r => typeof r.expectedImprovement === 'string' && r.expectedImprovement.includes('pr:42'))) {
    return simWorldFailure('REVIEW-LOOP expectedImprovement missing', JSON.stringify(rlActedPr42));
  }
  if (rlNoEffectPr42.length !== 3 || rlMetPr43.length < 1 || rlUnmeasuredPr44.length !== 1 || rlUnmeasuredPr44[0]?.status !== 'failed') {
    return simWorldFailure('REVIEW-LOOP next-tick verification missing', JSON.stringify({
      noEffect: rlNoEffectPr42.length, met: rlMetPr43.length, unmeasured: rlUnmeasuredPr44,
    }));
  }

  // ── 2. FLEET-LEAD (supervise via nodeRead/nodeReport + daily journal) ─────────────────────────────────────────
  const flRoot = join(ctx.universeRoot, 'fleet-lead-verify');
  const flDir = join(flRoot, 'loop-agents/fleet-conductor');
  mkdirSync(flDir, { recursive: true });
  const flPolicy = loadFleetConductorPolicy();
  const railIo = { stateRoot: flRoot, policy: loadRailPolicy().policy!, host: 'sim' };
  const flStart = Date.parse('2026-12-26T02:00:00Z');
  const atFl = (min: number) => new Date(flStart + min * 60_000);
  const sha = 'a'.repeat(40);
  const req = openRequest(railIo, { kind: 'rail', door: 'rail run', actor: { actor: 'graph:rail', basis: 'sim' } }, atFl(-120));
  assert(req.ok, JSON.stringify(req));
  assert(closeRequest(railIo, { ...req, kind: 'rail', door: 'rail run', actor: 'graph:rail' }, { rc: 0, target: sha }, atFl(-120)));

  let flRailCalls = 0;
  let flNoEffectMails = 0;
  let flFixCells: string[] = ['FLEET-FIX-1'];
  const flDb = canaryLedger(flRoot);
  try {
    const flPorts: ConductorPorts = {
      boards: () => ['0.4.28'], boardList: () => [], throughput: () => ({ lands: null, target: null }),
      boardSet: () => false, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => { throw Error('unexpected dispatch'); }, readBatch: () => null,
      pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
      prView: () => null, prReady: () => false,
      mail: (key) => {
        if (key.startsWith('fleet-no-effect:')) flNoEffectMails++;
        return true;
      },
      fleetLead: {
        lastInstallAt: () => atFl(-120).toISOString(),
        sinceInstall: () => flFixCells,
        railNow: () => { flRailCalls++; return true; },
        canary: async () => {},
      },
    };
    const flTick = async (min: number) => {
      const d = { dir: flDir, now: atFl(min), policy: flPolicy, ports: flPorts, runId: `fl-${min}` };
      await nodeRead(d);
      nodeReport(d);
    };
    for (let i = 0; i < 5; i++) {
      await flTick(i * 61);
    }
    ctx.recorder.event('fleet-lead-no-effect', { flRailCalls, flNoEffectMails });
    if (flRailCalls !== 3) return simWorldFailure('FLEET-LEAD 4th no-effect action not blocked', `expected 3 railNow calls, got ${flRailCalls}`);
    if (flNoEffectMails !== 1) return simWorldFailure('FLEET-LEAD escalation count', `expected 1 escalation mail, got ${flNoEffectMails}`);

    // Positive control on a second target whose blocker clears on the next tick
    flFixCells = ['FLEET-FIX-2'];
    await flTick(5 * 61);
    flFixCells = [];
    await flTick(6 * 61);

    const flHome = join(flRoot, 'loop-agents/fleet-lead');
    const flRows = readJournal(flHome, flStart - 60_000, flStart + 10 * 61 * 60_000);
    const flActed = flRows.filter(r => r.action === 'fleet-chain-push' && r.target === 'FLEET-FIX-1' && !r.verification);
    const flNoEffect = flRows.filter(r => r.action === 'fleet-chain-push' && r.target === 'FLEET-FIX-1' && r.verification === 'no-effect');
    const flMet = flRows.filter(r => r.action === 'fleet-chain-push' && r.target === 'FLEET-FIX-2' && r.verification === 'met');
    ctx.recorder.event('fleet-lead-journal', { acted: flActed.length, noEffect: flNoEffect.length, met: flMet.length });
    if (flActed.length !== 3 || !flActed.every(r => typeof r.expectedImprovement === 'string' && r.expectedImprovement.includes('FLEET-FIX-1'))) {
      return simWorldFailure('FLEET-LEAD expectedImprovement missing', JSON.stringify(flActed));
    }
    if (flNoEffect.length !== 3 || flMet.length !== 1) {
      return simWorldFailure('FLEET-LEAD next-tick verification missing', JSON.stringify({ noEffect: flNoEffect.length, met: flMet.length }));
    }
  } finally {
    flDb.close();
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-ORGAN-ACTION-VERIFY',
    title: 'FLEET-LEAD and REVIEW-LOOP block 4th no-effect action and journal next-tick verification',
    run: verifyOrganActionPromise,
  },
];
