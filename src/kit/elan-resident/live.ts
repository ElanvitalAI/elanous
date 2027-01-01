import { organizationSummary } from '../../nexus/world/guide/organization.js';
import { liveGoalBrief } from '../op-phase/goal-live.js';
// kit/elan-resident live ports — the brain LLM of a declared model and the live worker ledgers (fail-soft: null / empty).
import type { VoiceLlm } from '../../loop-agent/runtime.js';
import { join } from 'node:path';
import type { PaneRow, RegistryWorkerRow } from './discovery.js';
import { appendJsonl, fileReceipt, missingOrgansPath, pickOutcomesPath, residentVersionDriftMetric, writeContractFile, type ElanOrganDeps } from './index.js';

/** The judge LLM of `model`: an ACP ref (`agy:…` · `claude:…`) runs on the vendor's ACP CLI (llm.ts getProvider) · anything else is
 *  a uses.yaml loop-voice grade or a route id (role-llm agentVoiceLlm — the same pacing · pay conditions · fallbacks inside the
 *  grade · no fallback to the coordinator role LLM: a blocked brain is reported, never silently replaced). */
export function liveElanBrain(agentId: string, model: string, timeoutMs: number): VoiceLlm | null {
  const { parseAcpModelRef } = require('../../llm/acp-llm/backends.js') as typeof import('../../llm/acp-llm/backends.js');
  const acp = parseAcpModelRef(model);
  if (acp) {
    const llm = require('../../llm.js') as typeof import('../../llm.js');
    const p = llm.getProvider(model);
    if (!p.available()) return null;
    return {
      async complete(system, user) {
        const text = await llm.streamLLM([{ role: 'system', content: system }, { role: 'user', content: user }], () => {},
          { provider: p, model, maxTokens: 900, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: `loop-agent:${agentId}:brain` } as Parameters<typeof llm.streamLLM>[2]);
        if (!text.trim()) throw new Error(`${model}: empty answer`);
        return { text, model, runtime: `acp:${acp.backend}` };
      },
    };
  }
  const rl = require('../../loop-agent/role-llm.js') as typeof import('../../loop-agent/role-llm.js');
  const voice = rl.agentVoiceLlm({ id: agentId, voice: { role: 'coordinator', model } }, { site: `loop-agent:${agentId}:brain`, timeoutMs, declaredModelOnly: true, purpose: 'brain' }, { ...rl.liveRoleLlmDeps(), resolve: () => null, fallbacks: () => [] }).llm;
  if (!voice) return null;
  return { async complete(system, user) { return { ...await voice.complete(system, user), runtime: 'role-llm' }; } };
}

export { liveBuildFacts } from '../../version/live-build-facts.js';
import { liveBuildFacts } from '../../version/live-build-facts.js';

/** `address` = the Elan's mail address (agent.yaml identity.address) — the owner name pipeline-check.yaml stages[] use · absent = the id. */
export function liveElanOrganDeps(agentId: string, stateRoot: string, existence: string, address: string = agentId.toUpperCase()): ElanOrganDeps {
  return {
    agentId, existence, organization: now => `${liveGoalBrief(stateRoot, now)}\n\n${organizationSummary(stateRoot, now)}`, brain: (model, timeoutMs) => liveElanBrain(agentId, model, timeoutMs), receipt: fileReceipt(stateRoot, agentId),
    // PRESCRIPTION-TO-OWNER-KPI ①: the stage lines this address owns (pipeline-check.yaml) ⊕ the check's last reading
    stageContract: now => (require('../pipeline-check/owner-contract.js') as typeof import('../pipeline-check/owner-contract.js')).liveOwnerContract(stateRoot, address, now),
    contract: {
      write: (f) => writeContractFile(stateRoot, f),
      missing: (row) => appendJsonl(missingOrgansPath(stateRoot), row),
      outcome: (row) => appendJsonl(pickOutcomesPath(stateRoot, agentId), row),
      // ELAN-BODYLESS-ORGAN-RUNTIME: the shared prescription ladder (tc organ ledger) · the measure producer = the KPI tree owner
      ...(() => { try { return { ladder: (require('./ladder.js') as typeof import('./ladder.js')).liveLadder(stateRoot) }; } catch { return {}; } })(),
      lint: (key, to, body) => {
        const { openMsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = openMsgStore(defaultMsgStorePath());
        try { return store.appendWithProvenance({ from: agentId.toUpperCase(), to, kind: 'request', intent: 'request', priority: 2, refs: [`loop:${agentId}`, 'elan-contract-lint'], body }, key).id; }
        finally { store.close(); }
      },
      measureOwner: (kpi) => {
        const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
        return loadLiaisonMap()?.kpiTree.stages.find(st => st.kpi === kpi)?.owner || null;
      },
      bus: (key, line) => {
        const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
        busPost(stateRoot, { type: 'status', from: agentId.toUpperCase(), body: line, refs: [`loop:${agentId}`, 'notice:elan-contract'], key }, { space: 'OP' });
      },
    },
    build: liveBuildFacts,
    versionDrift: (_component, build) => residentVersionDriftMetric(stateRoot, build),
    // ELAN-DECISION-TEMPLATE — an owner the judge names must be a liaison-map actor (an address with a body to hand it to).
    owners: () => {
      const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
      return [...(loadLiaisonMap()?.actors.keys() ?? [])];
    },
    repair: (key, to, body) => {
      const { openMsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = openMsgStore(defaultMsgStorePath());
      try { return store.appendWithProvenance({ from: agentId.toUpperCase(), to, kind: 'request', intent: 'request', priority: 1, refs: [`loop:${agentId}`, 'elan-activation'], body }, key).id; }
      finally { store.close(); }
    },
  };
}

/** The seat registry rows (unreadable = none) and the federation pane rows (null = els does not answer). */
export async function liveWorkerLedgers(instanceRoot: string): Promise<{ registry: RegistryWorkerRow[]; panes: readonly PaneRow[] | null }> {
  let registry: RegistryWorkerRow[] = [];
  try {
    const sr = require('../../loops/seat-registry.js') as typeof import('../../loops/seat-registry.js');
    const r = sr.readSeatRegistry(sr.seatRegistryPath(instanceRoot));
    if (r.status === 'ready') registry = r.registry.seats.map(x => ({ address: x.address, host: x.host, wake: x.wake, ...(x.target ? { target: x.target } : {}), ...(x.runtime ? { runtime: x.runtime } : {}) }));
  } catch { registry = []; }
  let panes: readonly PaneRow[] | null = null;
  try { panes = await (require('../../els/federation-client.js') as typeof import('../../els/federation-client.js')).federationPaneRows(); } catch { panes = null; }
  return { registry, panes };
}
